import { CalendarDays, ChevronRight, Trash2, Zap } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiError } from '../../lib/api';
import {
  addNames,
  emptyCreateForm,
  loadCreateForm,
  planRoomCreation,
  saveCreateForm,
} from '../../lib/create-form';
import type { CreateForm } from '../../lib/create-form';
import { publishRoom } from '../../lib/flows';
import { isSubmitEnter } from '../../lib/ime';
import { parseRoomLink } from '../../lib/links';
import { TITLE_MAX } from '../../lib/text';
import { NameAdder } from '../components/NameAdder';
import { Button, Card, ErrorText, TextInput } from '../components/ui';
import { api, pendingLinks, rooms, storage } from '../services';
import { useQuickStore } from '../stores/useQuickStore';

function CreateRoomForm() {
  const navigate = useNavigate();
  const [form, setForm] = useState(() => loadCreateForm(storage));
  const [error, setError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const change = (next: CreateForm): void => {
    saveCreateForm(storage, next);
    setForm(next);
  };

  const add = (): void => {
    const names = addNames(form.names, form.input);
    if (!names.ok) return setNameError(names.message);
    setNameError(null);
    change({ ...form, names: names.value, input: '' });
  };

  const create = async (): Promise<void> => {
    const plan = planRoomCreation(form);
    if (!plan.ok) return setError(plan.message);
    setError(null);
    setBusy(true);
    const added = addNames(form.names, form.input);
    // 응답을 잃어도 같은 요청을 다시 보낼 수 있게 먼저 저장한다.
    change({
      ...form,
      names: added.ok ? added.value : form.names,
      input: '',
      pending: plan.value,
    });
    try {
      await publishRoom(api, rooms, plan.value);
      saveCreateForm(storage, emptyCreateForm());
      await navigate(`/room/${plan.value.roomId}`);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : '방을 만들지 못했어요.');
      setBusy(false);
    }
  };

  return (
    <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3">
      <TextInput
        label="방 이름"
        placeholder="제주 여행"
        maxLength={TITLE_MAX}
        value={form.title}
        onChange={(event) => change({ ...form, title: event.target.value })}
      />
      {form.names.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {form.names.map((name, index) => (
            <li key={name}>
              <Button
                aria-label={`${name} 빼기`}
                onClick={() =>
                  change({ ...form, names: form.names.filter((item) => item !== name) })
                }
              >
                {index === 0 ? `${name} (나 · 총무)` : name} ✕
              </Button>
            </li>
          ))}
        </ul>
      )}
      <NameAdder
        label="참여자 닉네임"
        placeholder={form.names.length === 0 ? '내 닉네임부터 입력' : '함께하는 사람'}
        value={form.input}
        error={nameError}
        onChange={(input) => change({ ...form, input })}
        onAdd={add}
      />
      <p className="text-sm text-sub">첫 번째 닉네임이 나(총무)예요.</p>
      <ErrorText>{error}</ErrorText>
      <Button variant="primary" onClick={() => void create()}>
        {busy ? '만드는 중…' : '방 만들기'}
      </Button>
    </fieldset>
  );
}

function PasteLink() {
  const navigate = useNavigate();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);

  const enter = (): void => {
    const link = parseRoomLink(text);
    const known = link && rooms.get(link.roomId);
    if (!link || (!link.inviteKey && !link.hostKey && !known)) {
      return setError('DutchDay 방 링크가 아니에요. 링크 전체를 붙여넣어 주세요.');
    }
    // 틀린 링크가 저장해 둔 키를 덮어쓰지 않도록, 확인은 방 화면에서 한다.
    pendingLinks.put(link);
    void navigate(`/room/${link.roomId}`);
  };

  return (
    <Card title="초대링크 붙여넣기">
      <div className="flex items-end gap-2">
        <TextInput
          label="받은 링크"
          placeholder="https://…"
          value={text}
          enterKeyHint="go"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (isSubmitEnter(event.nativeEvent)) enter();
          }}
        />
        <Button onClick={enter}>들어가기</Button>
      </div>
      <ErrorText>{error}</ErrorText>
    </Card>
  );
}

function RecentRoomList() {
  const [list, setList] = useState(() => rooms.list());
  if (list.length === 0) return null;
  return (
    <Card title="최근 방">
      <ul className="flex flex-col gap-1">
        {list.map((room) => (
          <li key={room.roomId} className="flex items-center gap-2">
            <Link
              to={`/room/${room.roomId}`}
              className="flex min-h-11 min-w-0 flex-1 items-center gap-2 font-semibold"
            >
              <span className="truncate">{room.title || '이름을 아직 못 불러온 방'}</span>
              {room.hostKey && (
                <span className="shrink-0 rounded-full bg-page px-2 py-1 text-xs text-accent">
                  총무
                </span>
              )}
            </Link>
            <Button
              variant="plain"
              aria-label={`${room.title || '방'} 목록에서 지우기`}
              onClick={() => {
                const warning = room.hostKey
                  ? '총무 링크를 따로 보관하지 않았다면 총무 권한을 되찾을 수 없어요. 목록에서 지울까요?'
                  : '이 기기의 목록에서 지울까요?';
                if (!window.confirm(warning)) return;
                rooms.remove(room.roomId);
                setList(rooms.list());
              }}
            >
              <Trash2 aria-hidden size={18} />
            </Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

const MENU_CLASS = 'flex min-h-24 w-full items-center gap-4 rounded-2xl bg-card p-4 text-left';

function MenuLabel({ title, description }: { title: string; description: string }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="text-lg font-bold">{title}</span>
      <span className="text-sm text-sub">{description}</span>
    </span>
  );
}

export function HomePage() {
  const hasDraft = useQuickStore(
    ({ draft }) => draft.expenses.length > 0 || draft.pending !== null,
  );
  const [creating, setCreating] = useState(() => {
    const form = loadCreateForm(storage);
    return form.title !== '' || form.names.length > 0 || form.input !== '';
  });
  return (
    <main className="flex flex-col gap-3">
      <header className="py-5">
        <h1>
          <img
            src="/dutchday-logo-header.png"
            alt="DutchDay"
            width={2000}
            height={443}
            className="h-9 w-auto"
          />
        </h1>
      </header>
      <Link to="/quick" className={MENU_CLASS}>
        <Zap aria-hidden className="shrink-0 text-accent" />
        <MenuLabel
          title="오늘 한 번 계산"
          description={hasDraft ? '하던 계산 이어서 하기' : '저장 없이 바로 N빵'}
        />
        <ChevronRight aria-hidden className="shrink-0 text-sub" />
      </Link>
      <div className="rounded-2xl bg-card">
        <button
          type="button"
          aria-expanded={creating}
          className={MENU_CLASS}
          onClick={() => setCreating(!creating)}
        >
          <CalendarDays aria-hidden className="shrink-0 text-accent" />
          <MenuLabel title="여러 날 함께 기록" description="방을 만들어 링크로 함께 보기" />
          <ChevronRight
            aria-hidden
            className={`shrink-0 text-sub ${creating ? 'rotate-90' : ''}`}
          />
        </button>
        {creating && (
          <div className="px-4 pb-4">
            <CreateRoomForm />
          </div>
        )}
      </div>
      <PasteLink />
      <RecentRoomList />
    </main>
  );
}
