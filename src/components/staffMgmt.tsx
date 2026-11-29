import { useMemo, useState } from 'react';
import { useDB } from '../context';
import { fmtINR, today } from '../db';
import type { Party, StaffProfile, WageType } from '../types';
import { Badge, Button, Card, Chips, Confirm, EmptyState, Input, Modal, SearchBar, Textarea, toast } from './ui';
import { WAGE_LABEL, ledgerPending, staffOf, workersOf } from '../staff';

const digits = (s?: string) => (s || '').replace(/\D/g, '');
const rateUnit = (t: WageType) => (t === 'daily' ? 'per day' : t === 'monthly' ? 'per month' : t === 'hourly' ? 'per hour' : '');
const wageText = (sp: StaffProfile) => (sp.wageType === 'contract' ? 'Contract / piece-rate' : `₹${sp.wageRate} ${rateUnit(sp.wageType)}`);
const WAGE_HELP: Record<WageType, string> = {
  daily: 'Paid for each day worked. Half day = half pay. Absent = no pay.',
  monthly: 'Fixed salary for the month. Pay is cut for absent days.',
  hourly: 'Paid for the hours worked each day.',
  contract: 'No daily wage. Paid per quintal in Hulling wages, or by manual entries.',
};
/** Round badge with the first letter of the name */
export function Avatar({ name, big }: { name: string; big?: boolean }) {
  const colors = ['bg-forest-100 text-forest-800', 'bg-blue-100 text-blue-800', 'bg-amber-100 text-amber-800', 'bg-rose-100 text-rose-800', 'bg-violet-100 text-violet-800', 'bg-teal-100 text-teal-800'];
  const c = colors[[...name].reduce((s, ch) => s + ch.charCodeAt(0), 0) % colors.length];
  return <span className={`${big ? 'w-11 h-11 text-lg' : 'w-9 h-9 text-sm'} rounded-full ${c} flex items-center justify-center font-extrabold shrink-0`}>{(name.trim()[0] || '?').toUpperCase()}</span>;
}

export function StaffTab({ onLedger }: { onLedger: (workerId: string) => void }) {
  const { db } = useDB();
  const [q, setQ] = useState('');
  const [show, setShow] = useState<'active' | 'inactive' | 'all'>('active');
  const [edit, setEdit] = useState<Party | 'new' | null>(null);
  const list = useMemo(() => workersOf(db)
    .filter(w => (show === 'all' ? true : show === 'inactive' ? !!w.staff?.inactive : !w.staff?.inactive))
    .filter(w => !q.trim() || `${w.name} ${w.phone || ''} ${w.staff?.role || ''} ${w.village || ''}`.toLowerCase().includes(q.trim().toLowerCase()))
    .sort((a, b) => a.name.localeCompare(b.name)), [db, q, show]);
  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        <div className="flex-1"><SearchBar value={q} onChange={setQ} placeholder="Search name, mobile, role…" /></div>
        <Button onClick={() => setEdit('new')}>＋ Add worker</Button>
      </div>
      <Chips value={show} onChange={v => setShow(v as typeof show)} options={[{ value: 'active', label: 'Working' }, { value: 'inactive', label: 'Not working' }, { value: 'all', label: 'All' }]} />
      {list.length === 0 ? (
        <Card><EmptyState title="No workers here yet" subtitle="Tap “＋ Add” to register a worker. Workers from your older hulling wage entries appear here automatically." /></Card>
      ) : list.map(w => {
        const sp = staffOf(w);
        const pending = ledgerPending(db, w.id);
        return (
          <div key={w.id} className="rounded-2xl bg-white border border-gray-100 shadow-soft p-3 space-y-2">
            <div className="flex items-start gap-3">
              <Avatar name={w.name} big />
              <div className="min-w-0 flex-1">
                <div className="text-[15px] font-extrabold truncate">{w.name}</div>
                <div className="text-xs text-gray-600">{w.staff ? wageText(sp) : 'Paid per quintal (hulling wages)'}{sp.role ? ` · ${sp.role}` : ''}</div>
                <div className="text-[11px] text-gray-500 truncate">{[w.phone, w.village || w.address].filter(Boolean).join(' · ') || 'No mobile / village saved'}</div>
              </div>
              <div className="flex flex-col items-end gap-1 shrink-0">
                {sp.inactive ? <Badge tone="gray">Not working</Badge> : <Badge tone="green">Working</Badge>}
                {pending !== 0 && <span className={`text-[11px] font-bold ${pending > 0 ? 'text-red-600' : 'text-amber-700'}`}>{pending > 0 ? `To pay ${fmtINR(pending, { decimals: 0 })}` : `Advance ${fmtINR(-pending, { decimals: 0 })}`}</span>}
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <button onClick={() => onLedger(w.id)} className="py-2 rounded-xl bg-forest-50 text-forest-800 text-xs font-bold active:scale-95">📒 Account</button>
              <button onClick={() => setEdit(w)} className="py-2 rounded-xl bg-blue-50 text-blue-800 text-xs font-bold active:scale-95">✎ Edit</button>
              {w.phone ? <a href={`tel:${w.phone}`} className="py-2 rounded-xl bg-gray-100 text-gray-800 text-xs font-bold text-center active:scale-95">📞 Call</a> : <span className="py-2 rounded-xl bg-gray-50 text-gray-300 text-xs font-bold text-center">📞 Call</span>}
            </div>
          </div>
        );
      })}
      {edit && <StaffForm worker={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function StaffForm({ worker, onClose }: { worker: Party | null; onClose: () => void }) {
  const { db, upsertParty } = useDB();
  const sp = staffOf(worker || undefined);
  const [name, setName] = useState(worker?.name || '');
  const [phone, setPhone] = useState(worker?.phone || '');
  const [village, setVillage] = useState(worker?.village || worker?.address || '');
  const [role, setRole] = useState(sp.role || '');
  const [joined, setJoined] = useState(sp.joiningDate || today());
  const [type, setType] = useState<WageType>(worker?.staff ? sp.wageType : 'daily');
  const [rate, setRate] = useState(sp.wageRate ? String(sp.wageRate) : '');
  const [ot, setOt] = useState(sp.otRate ? String(sp.otRate) : '');
  const [remarks, setRemarks] = useState(sp.remarks || '');
  const [active, setActive] = useState(!sp.inactive);
  const [reuse, setReuse] = useState<Party | null>(null);
  const profile = (): StaffProfile => ({
    role: role.trim() || undefined, joiningDate: joined || undefined, wageType: type, wageRate: Number(rate) || 0,
    otRate: Number(ot) > 0 ? Number(ot) : undefined, remarks: remarks.trim() || undefined, inactive: active ? undefined : true,
  });
  const write = (p: Party | null) => {
    const base = { name: name.trim(), phone: phone.trim() || undefined, village: village.trim() || undefined, staff: profile() };
    if (p) upsertParty({ id: p.id, ...base, types: p.types.includes('worker') ? p.types : [...p.types, 'worker'] });
    else upsertParty({ ...base, types: ['worker'], active: true, openingBalance: 0 });
    toast(worker ? 'Staff details saved' : 'Worker registered');
    onClose();
  };
  const save = () => {
    if (!name.trim()) { toast('Enter the worker name', 'error'); return; }
    if (type !== 'contract' && !(Number(rate) > 0)) { toast('Enter how much this worker is paid', 'error'); return; }
    if (worker) { write(worker); return; }
    // never create a second record for someone who is already in the app
    const n = name.trim().toLowerCase();
    const same = db.parties.find(p => p.name.trim().toLowerCase() === n || (digits(phone).length >= 7 && digits(p.phone) === digits(phone)));
    if (same?.types.includes('worker')) { toast(`“${same.name}” is already registered as a worker. Edit that record instead.`, 'error'); return; }
    if (same) { setReuse(same); return; }
    write(null);
  };
  return (
    <Modal open onClose={onClose} title={worker ? 'Edit staff member' : 'Register worker'} maxWidth="max-w-md"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={save}>Save</Button></>}>
      <div className="space-y-3">
        <Input label="Worker name *" value={name} onChange={e => setName(e.target.value)} />
        <div className="grid grid-cols-2 gap-2">
          <Input label="Mobile number" type="tel" inputMode="tel" value={phone} onChange={e => setPhone(e.target.value)} />
          <Input label="Job (optional)" value={role} onChange={e => setRole(e.target.value)} placeholder="e.g. Machine operator" />
        </div>
        <Input label="Village / address" value={village} onChange={e => setVillage(e.target.value)} />
        <Input label="Joining date" type="date" value={joined} onChange={e => setJoined(e.target.value)} />
        <div className="rounded-2xl border border-forest-100 bg-forest-50/50 p-2.5 space-y-2">
          <div className="text-xs font-extrabold text-forest-800">How is this worker paid?</div>
          <div className="grid grid-cols-2 gap-1.5">
            {(Object.keys(WAGE_LABEL) as WageType[]).map(k => (
              <button key={k} type="button" onClick={() => setType(k)} className={`py-2 rounded-xl border text-xs font-bold ${type === k ? 'bg-forest-600 text-white border-forest-600' : 'bg-white border-gray-200 text-gray-700'}`}>{WAGE_LABEL[k]}</button>
            ))}
          </div>
          <p className="text-[11px] text-forest-900">{WAGE_HELP[type]}</p>
        {type !== 'contract' ? (
          <div className="grid grid-cols-2 gap-2">
            <Input label={`Wage rate (₹ ${rateUnit(type)}) *`} type="number" inputMode="decimal" value={rate} onChange={e => setRate(e.target.value)} />
            <Input label="Overtime ₹ per hour (optional)" type="number" inputMode="decimal" value={ot} onChange={e => setOt(e.target.value)} placeholder="Leave blank = automatic" />
          </div>
        ) : null}
        </div>
        <Textarea label="Remarks" value={remarks} onChange={e => setRemarks(e.target.value)} />
        <label className="flex items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={active} onChange={e => setActive(e.target.checked)} /> Currently working</label>
      </div>
      <Confirm open={!!reuse} onClose={() => setReuse(null)} variant="primary" title="Use the existing record?" confirmText="Use existing record"
        message={`“${reuse?.name}” is already in the app (${reuse?.types.join(', ')}). The staff details will be added to that same record so there is no duplicate, and nothing is lost.`}
        onConfirm={() => write(reuse)} />
    </Modal>
  );
}
