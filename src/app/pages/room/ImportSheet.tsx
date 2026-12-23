/**
 * 엑셀·CSV 로 지출 한꺼번에 넣기. 파일은 이 기기 안에서만 읽는다(서버로 보내지 않고 저장하지 않는다).
 * 고른 줄만 지출로 한 건씩 등록하며, 끊기면 멈춘 곳부터 이어서 넣는다.
 */
import { FileDown } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { PatchExpenseBody } from '../../../lib/api-types';
import { buildTemplate, TEMPLATE_NAME, writeWorkbook } from '../../../lib/export-xlsx';
import { localDate } from '../../../lib/format';
import { IMPORT_ACCEPT, readTable } from '../../../lib/import-file';
import type { Table } from '../../../lib/import-file';
import {
  detectLayout,
  FIELD_LABEL,
  FIELDS,
  matchPayer,
  parseRows,
  rowToBody,
} from '../../../lib/import-rows';
import type { Field, Layout } from '../../../lib/import-rows';
import { createImportJob, PER_MINUTE, runImport } from '../../../lib/import-send';
import type { ImportJob } from '../../../lib/import-send';
import { MAX_EXPENSES } from '../../../lib/quick';
import { activeMembers, hostId } from '../../../lib/room-view';
import { downloadBlob } from '../../download';
import { ConfirmPanel } from '../../components/Confirm';
import { Sheet } from '../../components/Sheet';
import { Button, ErrorText, SelectInput, Won } from '../../components/ui';
import { api } from '../../services';
import type { RoomSession } from './session';
import { writeMessage } from './useRoom';

interface Loaded {
  readonly table: Table;
  readonly layout: Layout;
  /** 파일을 연 순간의 지출. 등록하는 동안 중복 표시가 바뀌지 않게 한다. */
  readonly existing: RoomSession['view']['expenses'];
}

const columnName = (index: number): string => String.fromCharCode(65 + (index % 26));

export function ImportSheet({
  session: { roomId, view, keys, isHost, me, refresh },
  onClose,
  onNotice,
}: {
  session: RoomSession;
  onClose: () => void;
  onNotice: (message: string) => void;
}) {
  const members = activeMembers(view.members);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [payerId, setPayerId] = useState(me || hostId(members));
  /** 파일의 결제자 이름 → 멤버. 이름이 같은 멤버는 자동으로 잇는다. */
  const [names, setNames] = useState<Readonly<Record<string, string>>>({});
  /** 기본 선택(중복 제외)에서 사용자가 바꾼 줄. */
  const [toggled, setToggled] = useState<ReadonlySet<number>>(new Set());
  const [job, setJob] = useState<ImportJob | null>(null);
  const [busy, setBusy] = useState(false);
  /** 넣다가 만 채로 닫으려고 해 한 번 더 묻는 중이다. */
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 넣은 지출이 총무의 승인을 기다리는 방인지. */
  const needsApproval = !isHost && view.room.require_expense_approval;
  const stopped = useRef(false);
  const today = localDate(new Date());

  useEffect(() => {
    stopped.current = false;
    return () => {
      stopped.current = true;
    };
  }, []);

  const rows = useMemo(
    () =>
      loaded ? parseRows(loaded.table, loaded.layout, { today, existing: loaded.existing }) : [],
    [loaded, today],
  );
  const payerOf = (payer: string): string =>
    names[payer] ?? (payer === '' ? undefined : matchPayer(members, payer)?.member_id) ?? payerId;
  const unknownPayers = [
    ...new Set(rows.map((row) => row.payer).filter((name) => name && !matchPayer(members, name))),
  ].slice(0, 20);
  const checked = (row: (typeof rows)[number]): boolean =>
    row.problem === null && row.duplicate === toggled.has(row.line);
  const selected = rows.filter(checked);
  const total = selected.reduce((sum, row) => sum + row.amountKrw, 0);
  const room = MAX_EXPENSES - view.expenses.length;
  const skipped = rows.filter((row) => row.problem !== null).length;
  const duplicated = rows.filter((row) => row.problem === null && row.duplicate).length;

  const open = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    setBusy(true);
    setError(null);
    const result = await readTable(file);
    setBusy(false);
    if (!result.ok) return setError(result.message);
    setLoaded({
      table: result.value,
      layout: detectLayout(result.value),
      existing: view.expenses,
    });
    setToggled(new Set());
    setNames({});
  };

  const downloadTemplate = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const names = members.map((member) => member.name);
      downloadBlob(await writeWorkbook(buildTemplate(names, today)), TEMPLATE_NAME);
    } catch {
      setError('양식을 만들지 못했어요. 연결을 확인하고 다시 눌러 주세요.');
    } finally {
      setBusy(false);
    }
  };

  const run = async (start: ImportJob): Promise<void> => {
    let latest = start;
    setJob(start);
    setBusy(true);
    setError(null);
    try {
      await runImport(api, { roomId, keys }, start, {
        onProgress: (progress) => {
          latest = progress;
          setJob(progress);
        },
        shouldStop: () => stopped.current,
      });
      await refresh();
      if (!stopped.current) {
        onNotice(
          `지출 ${start.items.length}건을 넣었어요.${needsApproval ? ' 총무가 승인하면 정산에 들어가요.' : ''}`,
        );
        onClose();
      }
    } catch (caught) {
      setJob(latest);
      setError(writeMessage(caught));
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const submit = (): void => {
    if (busy) return;
    if (job) return void run(job);
    if (selected.length === 0) return setError('넣을 줄을 골라 주세요.');
    if (selected.length > room) {
      return setError(
        `한 방에 지출은 ${MAX_EXPENSES}건까지예요. ${Math.max(0, room)}건만 더 넣을 수 있어요.`,
      );
    }
    const bodies: PatchExpenseBody[] = [];
    for (const row of selected) {
      const built = rowToBody(row, payerOf(row.payer), members);
      if (!built.ok) return setError(`${row.line}번째 줄: ${built.message}`);
      bodies.push(built.value);
    }
    void run(createImportJob(bodies));
  };

  const close = (): void => {
    if (job && !leaving) return setLeaving(true);
    if (job) void refresh();
    onClose();
  };

  const mapColumn = (field: Field, value: string): void => {
    if (!loaded) return;
    const { layout } = loaded;
    setToggled(new Set());
    setLoaded({
      ...loaded,
      layout: {
        ...layout,
        mapping: { ...layout.mapping, [field]: value === '' ? null : Number(value) },
      },
    });
  };

  const header = loaded?.table[loaded.layout.header];
  const example = loaded?.table[loaded.layout.header + 1];
  const width = Math.max(0, ...(loaded?.table.slice(0, 50).map((row) => row.length) ?? []));

  return (
    <Sheet
      title="지출 한꺼번에 넣기"
      onClose={close}
      footer={
        loaded && (
          <>
            <ErrorText>{error}</ErrorText>
            {leaving && job && (
              <ConfirmPanel
                question={`${job.items.length}건 중 ${job.done}건만 넣었어요. 그만할까요? 같은 파일을 다시 열면 이미 넣은 줄은 빼고 보여 드려요.`}
                confirmLabel="그만하기"
                cancelLabel="계속 넣기"
                onCancel={() => setLeaving(false)}
                onConfirm={close}
              />
            )}
            <Button
              variant="primary"
              disabled={busy || view.room.is_locked || (job === null && selected.length === 0)}
              onClick={submit}
            >
              {job
                ? busy
                  ? `넣는 중 ${job.done}/${job.items.length}`
                  : '이어서 넣기'
                : `${selected.length}건 넣기`}
            </Button>
          </>
        )
      }
    >
      {job ? (
        <div role="status" className="flex flex-col gap-2">
          <progress
            aria-label="넣은 지출"
            className="h-3 w-full"
            max={job.items.length}
            value={job.done}
          />
          <p className="font-semibold">
            {job.items.length}건 중 {job.done}건을 넣었어요. 화면을 닫지 말아 주세요.
          </p>
          {job.items.length > PER_MINUTE && (
            <p className="text-sm text-sub">1분에 {PER_MINUTE}건씩 나눠 넣어요.</p>
          )}
        </div>
      ) : (
        <>
          <p className="text-sm text-sub">
            엑셀(.xlsx)이나 CSV 의 첫 번째 시트를 읽어요. 파일은 이 기기 안에서만 읽고 서버로 보내지
            않아요.
          </p>
          <div className="flex flex-col gap-1">
            <Button
              className="flex items-center justify-center gap-2"
              disabled={busy}
              onClick={() => void downloadTemplate()}
            >
              <FileDown aria-hidden size={20} />
              양식 내려받기
            </Button>
            <p className="text-sm text-sub">
              날짜, 내용, 금액, 결제자 칸이 있는 엑셀이에요. (예시) 줄은 지우고 적어 주세요.
            </p>
          </div>
          {needsApproval && (
            <p className="text-sm font-semibold text-accent">
              이 방은 총무가 승인한 지출만 정산에 넣어요. 넣은 지출은 승인 대기로 올라가요.
            </p>
          )}
          <label className="flex flex-col gap-1 text-sm font-semibold text-sub">
            파일 고르기
            <input
              type="file"
              accept={IMPORT_ACCEPT}
              disabled={busy}
              className="min-h-11 text-base font-normal text-ink file:mr-3 file:min-h-11 file:rounded-xl file:border file:border-solid file:border-line file:bg-card file:px-4 file:font-semibold file:text-accent"
              onChange={(event) => {
                const input = event.currentTarget;
                void open(input.files?.[0]).then(() => {
                  // 같은 파일을 고쳐서 다시 골라도 읽게 한다.
                  input.value = '';
                });
              }}
            />
          </label>
          {!loaded && <ErrorText>{error}</ErrorText>}
          {busy && <p role="status">읽는 중…</p>}
        </>
      )}
      {loaded && !job && (
        <>
          <fieldset className="grid min-w-0 grid-cols-2 gap-2">
            <legend className="mb-2 font-bold">어느 칸이 무엇인지 확인해 주세요</legend>
            {FIELDS.map((field) => (
              <SelectInput
                key={field}
                label={FIELD_LABEL[field]}
                value={loaded.layout.mapping[field] ?? ''}
                onChange={(event) => mapColumn(field, event.target.value)}
              >
                <option value="">
                  {field === 'date'
                    ? '없음 (오늘)'
                    : field === 'payer'
                      ? '없음 (아래에서)'
                      : '없음'}
                </option>
                {Array.from({ length: width }, (_, index) => (
                  <option key={index} value={index}>
                    {columnName(index)}: {header?.[index] || example?.[index] || '빈 칸'}
                  </option>
                ))}
              </SelectInput>
            ))}
          </fieldset>
          <SelectInput
            label="결제자가 없는 줄은 누가 냈나요?"
            value={payerId}
            onChange={(event) => setPayerId(event.target.value)}
          >
            {members.map((member) => (
              <option key={member.member_id} value={member.member_id}>
                {member.name}
              </option>
            ))}
          </SelectInput>
          {unknownPayers.map((name) => (
            <SelectInput
              key={name}
              label={`파일의 '${name}'은(는) 누구인가요?`}
              value={payerOf(name)}
              onChange={(event) => setNames({ ...names, [name]: event.target.value })}
            >
              {members.map((member) => (
                <option key={member.member_id} value={member.member_id}>
                  {member.name}
                </option>
              ))}
            </SelectInput>
          ))}
          <p role="status" className="font-semibold">
            {rows.length}줄 중 {selected.length}건 · <Won amount={total} />
            <span className="block text-sm text-sub">
              모두 함께 쓴 것으로 나눠요. 넣은 뒤 한 건씩 고칠 수 있어요.
              {skipped > 0 && ` 읽을 수 없는 ${skipped}줄은 빼요.`}
              {duplicated > 0 && ` 이미 있는 지출 ${duplicated}건은 꺼 두었어요.`}
            </span>
          </p>
          <ul aria-label="미리보기" className="flex flex-col">
            {rows.map((row) => (
              <li key={row.line} className="border-b border-line last:border-0">
                <label className="flex min-h-14 items-center gap-3 py-1">
                  <input
                    type="checkbox"
                    className="size-6 shrink-0"
                    checked={checked(row)}
                    disabled={row.problem !== null}
                    onChange={() => {
                      const next = new Set(toggled);
                      if (!next.delete(row.line)) next.add(row.line);
                      setToggled(next);
                      setError(null);
                    }}
                  />
                  <span className="min-w-0 flex-1">
                    {row.title || '지출'}
                    <span
                      className={`block text-sm ${row.problem ? 'font-semibold text-send' : 'text-sub'}`}
                    >
                      {row.problem
                        ? `${row.line}번째 줄 · ${row.problem}`
                        : `${row.date} · ${members.find((m) => m.member_id === payerOf(row.payer))?.name ?? ''} 결제${
                            row.amountKrw < 0 ? ' · 환불' : ''
                          }${row.duplicate ? ' · 이미 있는 지출' : ''}`}
                    </span>
                  </span>
                  {!row.problem && (
                    <span className="shrink-0 font-bold">
                      <Won amount={row.amountKrw} />
                    </span>
                  )}
                </label>
              </li>
            ))}
          </ul>
        </>
      )}
    </Sheet>
  );
}
