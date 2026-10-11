import { getCurrentUser } from "@/lib/session";
import { db } from "@/lib/db";
import Link from "next/link";
import { TenureBadge } from "@/components/TenureBadge";
import { tenureLabel } from "@/lib/tenure";
import { gradeOf, gradeLabel, gradeBlurb, getReleaseDelays } from "@/lib/grading";

export const dynamic = "force-dynamic";

export default async function AccountPage() {
  const user = await getCurrentUser();
  if (!user) {
    return <div className="py-24 text-center text-slate-500">Not signed in.</div>;
  }

  const scoreEvents = await db.scoreEvent.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: "desc" },
    take: 8,
  });
  const releaseDelays = await getReleaseDelays();

  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-widest mb-2">
          My account
        </div>
        <h1 className="text-3xl font-bold tracking-tight text-slate-900 flex items-center gap-3">
          {user.name}
          <TenureBadge joinedAt={user.joinedAt} />
        </h1>
        <p className="text-sm text-slate-500 mt-1">{user.email}</p>
      </div>

      <ReliabilityCard score={user.score} events={scoreEvents} delays={releaseDelays} />

<div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
  <Detail label="Job title" value={user.jobTitle ?? "—"} />
  <Detail label="Department" value={user.department ?? "—"} />
  <Detail label="Employee ID" value={user.employeeId ?? "—"} mono />
  <Detail label="RFID tag" value={user.rfidTag} mono />
  <Detail label="Joined Accenture" value={
    user.joinedAt
      ? new Date(user.joinedAt).toLocaleDateString([], { year: "numeric", month: "long", day: "numeric" })
      : "—"
  } />
  {user.joinedAt && <Detail label="Tenure" value={tenureLabel(user.joinedAt)} />}
  <Detail label="Role" value={user.role === "admin" ? "Administrator" : "Standard user"} />
  <Detail label="Privacy acknowledged" value={
    user.privacyAckAt
      ? new Date(user.privacyAckAt).toLocaleDateString()
      : "Not on record"
  } />
</div>

<div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
  <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-widest mb-1">Vehicle</div>
  <Detail label="Make" value={user.carMake ?? "—"} />
  <Detail label="Model" value={user.carModel ?? "—"} />
  <Detail label="Year" value={user.carYear ? String(user.carYear) : "—"} />
  <Detail label="Plate" value={user.carPlate ?? "—"} mono />
</div>

      <Link
        href="/"
        className="inline-flex items-center gap-1 text-sm text-slate-700 hover:text-slate-900"
      >
        ← Back to home
      </Link>
    </div>
  );
}

function ReliabilityCard({
  score,
  events,
  delays,
}: {
  score: number;
  events: { id: number; type: string; delta: number; reason: string; createdAt: Date }[];
  delays: { good: number; fair: number; low: number };
}) {
  const grade = gradeOf(score);
  const style = {
    good: { chip: "bg-emerald-100 text-emerald-800 border-emerald-300", bar: "bg-emerald-500" },
    fair: { chip: "bg-amber-100 text-amber-800 border-amber-300", bar: "bg-amber-500" },
    low: { chip: "bg-rose-100 text-rose-800 border-rose-300", bar: "bg-rose-500" },
  }[grade];

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-widest mb-1">
            Reliability grade
          </div>
          <div className="flex items-center gap-2">
            <span className={`text-sm font-semibold px-2.5 py-0.5 rounded-full border ${style.chip}`}>
              {gradeLabel(grade)}
            </span>
            <span className="text-sm text-slate-500">{score}/100</span>
          </div>
        </div>
      </div>

      <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden">
        <div className={`h-full ${style.bar}`} style={{ width: `${score}%` }} />
      </div>

      <p className="text-sm text-slate-600">{gradeBlurb(grade, delays[grade])}</p>
      <p className="text-xs text-slate-500">
        Your grade reflects how reliably you use your bookings. Completing a charge nudges it up;
        a no-show (a reserved slot you never use) lowers it. It recovers gradually over time, and
        it only affects how quickly you&apos;re told about freed-up slots — never your ability to book.
      </p>

      {events.length > 0 && (
        <div className="border-t border-slate-100 pt-3">
          <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider mb-2">
            Recent activity
          </div>
          <ul className="space-y-1.5">
            {events.map((e) => (
              <li key={e.id} className="flex items-center justify-between text-sm">
                <span className="text-slate-600 truncate pr-3">{e.reason}</span>
                <span
                  className={`font-mono font-semibold shrink-0 ${
                    e.delta > 0 ? "text-emerald-600" : e.delta < 0 ? "text-rose-600" : "text-slate-400"
                  }`}
                >
                  {e.delta > 0 ? `+${e.delta}` : e.delta}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function Detail({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-center justify-between">
      <div className="text-xs font-semibold text-slate-500 uppercase tracking-wider">{label}</div>
      <div className={`text-sm font-medium text-slate-900 ${mono ? "font-mono" : ""}`}>{value}</div>
    </div>
  );
}