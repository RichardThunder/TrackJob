import { BriefcaseBusiness, ArrowUpRight } from "lucide-react";
export const statuses: Record<string, string> = {
  unknown: "待核实",
  submitted: "已投递",
  screening: "筛选中",
  assessment: "测评中",
  interview: "面试中",
  offer: "已获 Offer",
  rejected: "未通过",
  withdrawn: "已撤回",
};
export type Row = Record<string, any>;
export const date = (s: any, precision?: string) =>
  s
    ? new Date(s).toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        month: "2-digit",
        day: "2-digit",
        hour: precision === "date" ? undefined : "2-digit",
        minute: precision === "date" ? undefined : "2-digit",
      })
    : "尚无记录";
export function Badge({ status }: { status: string }) {
  return (
    <span className={"badge " + status}>
      <i />
      {statuses[status] || status || "待核实"}
    </span>
  );
}
export function Empty({ text, sub }: { text: string; sub: string }) {
  return (
    <div className="empty">
      <BriefcaseBusiness size={28} />
      <strong>{text}</strong>
      <p>{sub}</p>
    </div>
  );
}
export function ApplicationTable({
  rows,
  jobOf,
  open,
}: {
  rows: Row[];
  jobOf: (a: Row) => Row;
  open: (a: Row) => void;
}) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>公司 / 岗位</th>
            <th>工作地点</th>
            <th>当前阶段</th>
            <th>投递时间</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((a) => {
            const j = jobOf(a);
            return (
              <tr
                key={a.id}
                onClick={() => open(a)}
                tabIndex={0}
                onKeyDown={(e) => e.key === "Enter" && open(a)}
              >
                <td>
                  <div className="company-cell">
                    <span className="company-icon">
                      {j.company?.slice(0, 1) || "职"}
                    </span>
                    <div>
                      <strong>{j.company || "未命名公司"}</strong>
                      <p>{j.title || "岗位待补充"}</p>
                    </div>
                  </div>
                </td>
                <td className="muted">{j.location || "—"}</td>
                <td>
                  <Badge status={a.status} />
                </td>
                <td className="muted">
                  {(!a.applied_at && a.official_day) || date(
                    a.applied_at,
                    a.events?.find((e: Row) => e.evidence?.applied_at_precision)
                      ?.evidence?.applied_at_precision,
                  )}
                </td>
                <td>
                  <ArrowUpRight size={16} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {!rows.length && (
        <Empty
          text="这里还没有投递记录"
          sub="记录你的第一份投递，让进度清晰可见。"
        />
      )}
    </div>
  );
}
