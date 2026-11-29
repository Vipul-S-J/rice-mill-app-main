import { useMemo, useState } from 'react';
import { useDB } from '../context';
import { fmtDate, fmtINR, round2, today } from '../db';
import type { AttendanceStatus } from '../types';
import { toast } from './ui';
import { LabourPage } from './labour';
import { StaffTab } from './staffMgmt';
import { AttendanceTab } from './staffAttendance';
import { AdvancesTab, LedgerTab } from './staffMoney';
import { PayrollTab } from './staffPayroll';
import { StaffReportsTab } from './staffReports';
import { Avatar } from './staffMgmt';
import { WAGE_LABEL, ledgerPending, monthOf, monthLabel, outstandingAdvance, workersOf } from '../staff';

type Tab = 'staff' | 'attendance' | 'ledger' | 'advances' | 'payroll' | 'hulling' | 'reports';
const SECTIONS: { id: Tab; icon: string; title: string; hint: string }[] = [
  { id: 'staff', icon: '👷', title: 'Workers', hint: 'Add or edit workers and wages' },
  { id: 'attendance', icon: '✅', title: 'Attendance', hint: 'All days, monthly view, farm work' },
  { id: 'advances', icon: '💵', title: 'Advances', hint: 'Money given before salary' },
  { id: 'payroll', icon: '🧾', title: 'Monthly salary', hint: 'Make salary, then pay it' },
  { id: 'hulling', icon: '🌾', title: 'Hulling wages', hint: 'Paid per quintal hulled' },
  { id: 'ledger', icon: '📒', title: 'Worker account', hint: 'Everything for one worker' },
  { id: 'reports', icon: '📊', title: 'Reports', hint: 'Attendance, salary, advances' },
];

/** The one Labour & Staff section. Opens on a simple home screen; each job is one big button. */
export function LabourStaffPage() {
  const [tab, setTab] = useState<Tab | 'home'>('home');
  const [ledgerWorker, setLedgerWorker] = useState('');
  const sec = SECTIONS.find(s => s.id === tab);
  return (
    <div className="p-3 space-y-3 pb-6">
      {tab !== 'home' && (
        <button onClick={() => setTab('home')} className="flex items-center gap-2 w-full text-left rounded-2xl bg-white border border-gray-100 shadow-soft px-3 py-2.5 active:scale-[0.99]">
          <span className="w-8 h-8 rounded-xl bg-forest-50 text-forest-700 flex items-center justify-center text-lg font-bold">‹</span>
          <span className="min-w-0"><span className="block text-[11px] text-gray-500">Back to Labour &amp; Staff</span><span className="block text-sm font-extrabold text-forest-800">{sec?.icon} {sec?.title}</span></span>
        </button>
      )}
      {tab === 'home' && <Home go={setTab} />}
      {tab === 'staff' && <StaffTab onLedger={id => { setLedgerWorker(id); setTab('ledger'); }} />}
      {tab === 'attendance' && <AttendanceTab />}
      {tab === 'ledger' && <LedgerTab key={ledgerWorker} presetWorker={ledgerWorker} />}
      {tab === 'advances' && <AdvancesTab />}
      {tab === 'payroll' && <PayrollTab />}
      {tab === 'hulling' && <div className="-m-3"><LabourPage /></div>}
      {tab === 'reports' && <StaffReportsTab />}
    </div>
  );
}

const MARKS: { v: AttendanceStatus; label: string; on: string }[] = [
  { v: 'present', label: 'Present', on: 'bg-green-600 text-white border-green-600' },
  { v: 'half', label: 'Half', on: 'bg-amber-500 text-white border-amber-500' },
  { v: 'absent', label: 'Absent', on: 'bg-red-600 text-white border-red-600' },
];

function Home({ go }: { go: (t: Tab) => void }) {
  const { db, saveAttendanceBatch } = useDB();
  const t = today(), m = monthOf(t);
  const s = useMemo(() => {
    const active = workersOf(db).filter(w => !w.staff?.inactive);
    const daily = active.filter(w => w.staff && w.staff.wageType !== 'contract').sort((a, b) => a.name.localeCompare(b.name));
    const todayRec = new Map(db.attendance.filter(a => a.date === t).map(a => [a.workerId, a]));
    const payrolls = db.payrolls.filter(p => p.month === m);
    return {
      active: active.length, daily, todayRec,
      pending: round2(active.reduce((x, w) => x + Math.max(0, ledgerPending(db, w.id)), 0)),
      adv: round2(active.reduce((x, w) => x + outstandingAdvance(db, w.id, t), 0)),
      noPayroll: daily.filter(w => !payrolls.some(p => p.workerId === w.id)).length,
      drafts: payrolls.filter(p => p.status === 'draft').length,
    };
  }, [db, t, m]);
  const marked = s.daily.filter(w => s.todayRec.has(w.id)).length;
  const mark = (workerId: string, status: AttendanceStatus) => {
    saveAttendanceBatch([{ date: t, workerId, status }]);
    toast('Saved');
  };
  return (
    <div className="space-y-3">
      <div className="rounded-3xl bg-gradient-to-br from-forest-700 to-forest-500 text-white p-4 shadow-lg shadow-forest-700/20">
        <div className="text-xs text-forest-100">{fmtDate(t)}</div>
        <div className="text-lg font-extrabold">Labour &amp; Staff</div>
        <div className="grid grid-cols-3 gap-2 mt-3 text-center">
          <div className="rounded-2xl bg-white/15 py-2"><div className="text-lg font-extrabold">{s.active}</div><div className="text-[10px] text-forest-100">Workers</div></div>
          <div className="rounded-2xl bg-white/15 py-2"><div className="text-lg font-extrabold">{fmtINR(s.pending, { decimals: 0 })}</div><div className="text-[10px] text-forest-100">To pay</div></div>
          <div className="rounded-2xl bg-white/15 py-2"><div className="text-lg font-extrabold">{fmtINR(s.adv, { decimals: 0 })}</div><div className="text-[10px] text-forest-100">Advances</div></div>
        </div>
      </div>

      <div className="rounded-3xl bg-white border border-gray-100 shadow-soft p-3 space-y-2">
        <div className="flex items-center justify-between">
          <div><div className="text-sm font-extrabold text-forest-800">Today's attendance</div><div className="text-[11px] text-gray-500">{s.daily.length ? `${marked} of ${s.daily.length} marked · tap to save` : 'No monthly / daily workers yet'}</div></div>
          {s.daily.length > 0 && <button className="text-xs font-bold text-forest-700" onClick={() => go('attendance')}>More ›</button>}
        </div>
        {s.daily.length === 0 ? (
          <div className="rounded-2xl bg-forest-50 p-3 text-xs text-forest-900 space-y-2">
            <div>Add your workers once, then mark attendance here every day with one tap.</div>
            <button onClick={() => go('staff')} className="w-full py-2.5 rounded-xl bg-forest-600 text-white font-bold text-sm active:scale-[0.98]">＋ Add first worker</button>
          </div>
        ) : s.daily.map(w => {
          const rec = s.todayRec.get(w.id);
          return (
            <div key={w.id} className="flex items-center gap-2">
              <Avatar name={w.name} />
              <div className="min-w-0 flex-1"><div className="text-[13px] font-semibold truncate">{w.name}</div><div className="text-[10px] text-gray-500">{rec ? (rec.status === 'leave' ? 'On leave' : 'Marked') : 'Not marked'}</div></div>
              <div className="flex gap-1 shrink-0">
                {MARKS.map(x => (
                  <button key={x.v} onClick={() => rec?.status !== x.v && mark(w.id, x.v)} aria-label={`${w.name} ${x.label}`}
                    className={`min-w-[52px] h-10 rounded-xl border text-[11px] font-bold active:scale-95 ${rec?.status === x.v ? x.on : 'bg-white border-gray-200 text-gray-600'}`}>{x.label}</button>
                ))}
              </div>
            </div>
          );
        })}
      </div>

      {(s.noPayroll > 0 || s.drafts > 0) && (
        <button onClick={() => go('payroll')} className="w-full text-left rounded-2xl bg-amber-50 border border-amber-200 p-3 active:scale-[0.99]">
          <div className="text-sm font-bold text-amber-900">🧾 {monthLabel(m)} salary</div>
          <div className="text-[11px] text-amber-800">{s.noPayroll > 0 ? `${s.noPayroll} worker(s) not made yet. ` : ''}{s.drafts > 0 ? `${s.drafts} draft(s) waiting to be finalised.` : ''} Tap to continue ›</div>
        </button>
      )}

      <div className="grid grid-cols-2 gap-2">
        {SECTIONS.map(x => (
          <button key={x.id} onClick={() => go(x.id)} className="rounded-2xl border border-gray-100 bg-white p-3 text-left shadow-soft active:scale-[0.97] transition-all">
            <div className="w-10 h-10 rounded-xl bg-forest-50 flex items-center justify-center text-xl mb-1.5">{x.icon}</div>
            <div className="text-sm font-extrabold text-gray-900 leading-tight">{x.title}</div>
            <div className="text-[11px] text-gray-500 leading-snug">{x.hint}</div>
          </button>
        ))}
      </div>
      <p className="text-[11px] text-gray-500 px-1">Workers from your older hulling wage entries are still here with all their payments. Open <b>Workers</b> to add wage details ({Object.values(WAGE_LABEL).slice(0, 3).join(', ').toLowerCase()}) when you want attendance or salary for them.</p>
      {s.daily.length === 0 && s.active > 0 && <p className="text-[11px] text-gray-500 px-1">{s.active} worker(s) are paid per quintal in Hulling wages, so they do not need attendance.</p>}
    </div>
  );
}
