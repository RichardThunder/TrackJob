import hashlib, json, os, sqlite3
from contextlib import contextmanager
from pathlib import Path


def root():
    path = Path(
        os.getenv("TRACKJOB_VAULT", "~/.local/share/trackjob-workflow")
    ).expanduser()
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    return path


def digest(data):
    if not isinstance(data, bytes):
        data = json.dumps(data, sort_keys=True, ensure_ascii=False).encode()
    return hashlib.sha256(data).hexdigest()


@contextmanager
def store():
    db = sqlite3.connect(root() / "vault.sqlite3", timeout=20)
    try:
        db.execute(
            "create table if not exists objects(kind text,key text,value text,primary key(kind,key))"
        )
        db.execute("begin immediate")
        yield db
        db.commit()
    finally:
        db.close()


def get(db, kind, key, default=None):
    r = db.execute(
        "select value from objects where kind=? and key=?", (kind, key)
    ).fetchone()
    return json.loads(r[0]) if r else default


def put(db, kind, key, value):
    db.execute(
        "insert into objects values(?,?,?) on conflict(kind,key) do update set value=excluded.value",
        (kind, key, json.dumps(value, ensure_ascii=False)),
    )


def items(kind):
    with store() as db:
        return {
            k: json.loads(v)
            for k, v in db.execute(
                "select key,value from objects where kind=? order by rowid", (kind,)
            )
        }
