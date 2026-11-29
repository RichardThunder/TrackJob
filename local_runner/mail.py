"""Gmail consent and sent-mail verification, credentials in the operating-system keyring."""

import base64, json, hashlib, os
from email.message import EmailMessage
from email import policy
from email.parser import BytesParser
import httpx, keyring
from google.oauth2.credentials import Credentials
from google.auth.transport.requests import Request
from google_auth_oauthlib.flow import InstalledAppFlow

SCOPES = [
    "https://www.googleapis.com/auth/gmail.send",
    "https://www.googleapis.com/auth/gmail.readonly",
]


def connect(client_file, account):
    flow = InstalledAppFlow.from_client_secrets_file(client_file, SCOPES)
    cred = flow.run_local_server(port=0)
    keyring.set_password("trackjob-gmail", account, cred.to_json())


def native_token(account):
    raw = keyring.get_password("trackjob-gmail", account)
    if not raw:
        raise ValueError("请先连接此 Gmail 账号")
    cred = Credentials.from_authorized_user_info(json.loads(raw), SCOPES)
    if not cred.valid:
        cred.refresh(Request())
        keyring.set_password("trackjob-gmail", account, cred.to_json())
    return cred.token


class Gmail:
    def __init__(self, account):
        if os.getenv("TRACKJOB_DESKTOP_URL"):
            from .desktop import request

            token = request("mail-token", {"account": account})["token"]
        else:
            token = native_token(account)
        self.http = httpx.Client(
            base_url="https://gmail.googleapis.com/gmail/v1/users/me/",
            headers={"Authorization": "Bearer " + token},
            timeout=30,
        )

    def send(self, attempt, to, subject, body, files):
        msg = EmailMessage()
        msg["To"] = to
        msg["Subject"] = subject
        msg["Message-ID"] = "<" + attempt + "@trackjob.local>"
        msg.set_content(body)
        for file, name in files:
            msg.add_attachment(
                file.read_bytes(),
                maintype="application",
                subtype="octet-stream",
                filename=name,
            )
        raw = base64.urlsafe_b64encode(msg.as_bytes()).decode()
        response = self.http.post("messages/send", json={"raw": raw})
        response.raise_for_status()

    def find(self, query):
        r = self.http.get("messages", params={"q": query, "maxResults": 5})
        r.raise_for_status()
        return r.json().get("messages", [])

    def sent(self, attempt, to):
        for x in self.find("in:sent rfc822msgid:" + attempt + "@trackjob.local"):
            r = self.http.get("messages/" + x["id"], params={"format": "raw"})
            r.raise_for_status()
            d = r.json()
            msg = BytesParser(policy=policy.default).parsebytes(
                base64.urlsafe_b64decode(d["raw"])
            )
            if (
                "SENT" not in d["labelIds"]
                or str(msg["Message-ID"]) != "<" + attempt + "@trackjob.local>"
                or str(msg["To"]).casefold() != to.casefold()
            ):
                continue
            return {
                "source": "https://mail.google.com/mail/u/0/#sent/" + x["id"],
                "files": [
                    hashlib.sha256(p.get_payload(decode=True)).hexdigest()
                    for p in msg.iter_attachments()
                ],
                "sent_ms": int(d["internalDate"]),
            }

    def confirmed(self, attempt, employer, phrase, title):
        if not employer or not phrase:
            return None
        for x in self.find(
            "from:" + employer + " subject:" + json.dumps(title, ensure_ascii=False)
        ):
            r = self.http.get("messages/" + x["id"], params={"format": "raw"})
            r.raise_for_status()
            msg = BytesParser(policy=policy.default).parsebytes(
                base64.urlsafe_b64decode(r.json()["raw"])
            )
            from email.utils import parseaddr

            if parseaddr(str(msg["From"]))[1].lower() != employer.lower():
                continue
            references = (
                str(msg.get("References", "")) + " " + str(msg.get("In-Reply-To", ""))
            )
            body = msg.get_body(preferencelist=("plain",))
            if (
                attempt + "@trackjob.local" in references
                and body
                and phrase in body.get_content()
                and title in str(msg["Subject"])
            ):
                return "https://mail.google.com/mail/u/0/#all/" + x["id"]
