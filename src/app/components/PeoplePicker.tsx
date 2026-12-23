/** 자주 쓰는 참여자와 그룹을 한 번 눌러 넣는다. 방 만들기와 빠른 정산이 함께 쓴다. */
import { useState } from 'react';
import { MAX_GROUPS, MAX_PEOPLE } from '../../lib/preset-limits';
import { removeGroup, removePerson, saveGroup, savePeopleNames } from '../../lib/people';
import type { AddedPeople, People } from '../../lib/people';
import { NAME_MAX } from '../../lib/text';
import { useAccount, usePresets, useTask } from '../hooks';
import { people } from '../services';
import { showToast } from '../toasts';
import { ConfirmButton } from './Confirm';
import { NameAdder } from './NameAdder';
import { Sheet } from './Sheet';
import { Button, Chip, ErrorText, TextInput } from './ui';

/** 접었을 때 보여 주는 그룹과 이름의 수. 카드가 길어지지 않게 한다. */
const SHORT_GROUPS = 4;
const SHORT_NAMES = 6;

export function PeopleSheet({
  current,
  onClose,
}: {
  current: readonly string[];
  onClose: () => void;
}) {
  const { value, loading, unreadable } = usePresets(people);
  const signedIn = useAccount().username !== null;
  const [name, setName] = useState('');
  const [group, setGroup] = useState('');
  const [members, setMembers] = useState<readonly string[]>([]);
  const names = useTask();
  const groups = useTask();
  const busy = names.busy || groups.busy || loading;

  const unsaved = current.filter((item) => !value.names.includes(item));
  const change = (task: typeof names, edit: (now: People) => People, done?: string) =>
    task
      .run(() => people.change(edit))
      .then((ok) => {
        if (ok && done !== undefined) showToast(done);
        return ok;
      });

  return (
    <Sheet title="자주 쓰는 참여자" onClose={onClose}>
      <p className="text-sm text-sub">
        {signedIn
          ? '이름만 내 계정에 암호화해 저장해요. 다른 사람에게 보이지 않아요.'
          : '이름만 이 기기에 저장해요. 다른 사람에게 보이지 않아요.'}
      </p>
      {loading && <p role="status">계정에서 불러오는 중…</p>}
      {unreadable && (
        <p role="alert" className="text-sm font-semibold text-send">
          계정에 저장한 내용을 읽지 못했어요. 새로 저장하면 그 내용으로 바뀌어요.
        </p>
      )}
      <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3">
        <h3 className="font-bold">
          참여자 {value.names.length}/{MAX_PEOPLE}
        </h3>
        <NameAdder
          label="저장할 이름"
          placeholder="쉼표로 여러 명"
          value={name}
          error={names.error}
          onChange={setName}
          onAdd={() =>
            void change(names, (now) => savePeopleNames(now, name)).then((ok) => {
              if (ok) setName('');
            })
          }
        />
        {unsaved.length > 0 && (
          <Button
            onClick={() =>
              void change(
                names,
                (now) => savePeopleNames(now, unsaved.join(',')),
                `${unsaved.length}명을 저장했어요.`,
              )
            }
          >
            지금 넣은 참여자 {unsaved.length}명 저장
          </Button>
        )}
        {value.names.length > 0 && (
          <ul aria-label="저장한 참여자" className="flex flex-col">
            {value.names.map((item) => (
              <li key={item} className="flex flex-wrap items-center justify-between gap-x-2">
                <span className="min-w-0 flex-1">{item}</span>
                <ConfirmButton
                  variant="danger"
                  className="shrink-0 whitespace-nowrap"
                  aria-label={`${item} 삭제`}
                  question={`자주 쓰는 참여자에서 '${item}'을(를) 삭제할까요? 그룹에서도 빠져요.`}
                  confirmLabel="삭제하기"
                  onConfirm={() =>
                    void change(names, (now) => removePerson(now, item), '참여자를 삭제했어요.')
                  }
                >
                  삭제
                </ConfirmButton>
              </li>
            ))}
          </ul>
        )}
        <h3 className="border-t border-line pt-3 font-bold">
          그룹 {value.groups.length}/{MAX_GROUPS}
        </h3>
        {value.groups.length > 0 && (
          <ul aria-label="저장한 그룹" className="flex flex-col gap-2">
            {value.groups.map((item) => (
              <li key={item.name} className="flex flex-wrap items-center justify-between gap-x-2">
                <span className="min-w-0 flex-1">
                  <span className="font-semibold">{item.name}</span>
                  <span className="block text-sm text-sub">{item.members.join(', ')}</span>
                </span>
                <span className="contents">
                  <Button
                    variant="plain"
                    className="shrink-0 whitespace-nowrap"
                    aria-label={`${item.name} 그룹 수정`}
                    onClick={() => {
                      groups.setError(null);
                      setGroup(item.name);
                      setMembers(item.members);
                    }}
                  >
                    수정
                  </Button>
                  <ConfirmButton
                    variant="danger"
                    className="shrink-0 whitespace-nowrap"
                    aria-label={`${item.name} 그룹 삭제`}
                    question={`'${item.name}' 그룹을 삭제할까요? 참여자 이름은 남아요.`}
                    confirmLabel="삭제하기"
                    onConfirm={() =>
                      void change(
                        groups,
                        (now) => removeGroup(now, item.name),
                        '그룹을 삭제했어요.',
                      )
                    }
                  >
                    삭제
                  </ConfirmButton>
                </span>
              </li>
            ))}
          </ul>
        )}
        {value.names.length === 0 ? (
          <p className="text-sm text-sub">참여자를 먼저 저장하면 그룹으로 묶을 수 있어요.</p>
        ) : (
          <>
            <TextInput
              label="그룹 이름"
              placeholder="동아리, 점심팀…"
              maxLength={NAME_MAX}
              value={group}
              onChange={(event) => setGroup(event.target.value)}
            />
            <div role="group" aria-label="그룹 참여자" className="flex flex-wrap gap-2">
              {value.names.map((item) => {
                const selected = members.includes(item);
                return (
                  <Chip
                    key={item}
                    selected={selected}
                    onClick={() =>
                      setMembers(
                        selected ? members.filter((other) => other !== item) : [...members, item],
                      )
                    }
                  >
                    {item}
                  </Chip>
                );
              })}
            </div>
            <ErrorText>{groups.error}</ErrorText>
            <Button
              onClick={() =>
                void change(
                  groups,
                  (now) =>
                    saveGroup(
                      now,
                      group,
                      // 고른 뒤에 지운 이름은 넣지 않는다.
                      members.filter((item) => now.names.includes(item)),
                    ),
                  '그룹을 저장했어요.',
                ).then((ok) => {
                  if (!ok) return;
                  setGroup('');
                  setMembers([]);
                })
              }
            >
              그룹 저장
            </Button>
          </>
        )}
      </fieldset>
    </Sheet>
  );
}

export function PeoplePicker({
  current,
  onPick,
}: {
  /** 이미 넣은 이름. */
  current: readonly string[];
  /** 못 넣으면 까닭을 돌려준다. */
  onPick: (names: readonly string[]) => AddedPeople | string;
}) {
  const { value, loading } = usePresets(people);
  const [managing, setManaging] = useState(false);
  const [all, setAll] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const left = value.names.filter((name) => !current.includes(name));
  const groups = all ? value.groups : value.groups.slice(0, SHORT_GROUPS);
  const shown = all ? left : left.slice(0, SHORT_NAMES);
  const more = value.groups.length > SHORT_GROUPS || left.length > SHORT_NAMES;

  const pick = (names: readonly string[]): void => {
    const result = onPick(names);
    if (typeof result === 'string') return setNotice(result);
    const { added, skipped } = result;
    setNotice(
      [
        added > 0 ? `${added}명을 넣었어요.` : '넣을 사람이 없어요.',
        skipped > 0 && ` 이미 있거나 50명을 넘는 ${skipped}명은 뺐어요.`,
      ]
        .filter(Boolean)
        .join(''),
    );
  };

  return (
    <div role="group" aria-label="자주 쓰는 참여자" className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-semibold text-sub">자주 쓰는 참여자</span>
        <Button
          variant="plain"
          className="shrink-0 whitespace-nowrap"
          aria-label="자주 쓰는 참여자 관리"
          onClick={() => setManaging(true)}
        >
          관리
        </Button>
      </div>
      {(value.groups.length > 0 || shown.length > 0) && (
        <div className="flex flex-wrap gap-2">
          {groups.map((group) => (
            <Button
              key={`group:${group.name}`}
              aria-label={`${group.name} 그룹 ${group.members.length}명 넣기`}
              onClick={() => pick(group.members)}
            >
              {group.name} ({group.members.length}명)
            </Button>
          ))}
          {shown.map((name) => (
            <Button
              key={name}
              variant="plain"
              className="border border-line"
              aria-label={`${name} 넣기`}
              onClick={() => pick([name])}
            >
              {name}
            </Button>
          ))}
          {more && (
            <Button variant="plain" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? '접기' : '더 보기'}
            </Button>
          )}
        </div>
      )}
      {value.names.length === 0 && (
        <p className="text-sm text-sub">
          {loading
            ? '계정에서 불러오는 중…'
            : '자주 함께하는 사람을 저장해 두면 한 번에 넣을 수 있어요.'}
        </p>
      )}
      <p role="status" className="text-sm font-semibold text-sub empty:hidden">
        {notice}
      </p>
      {managing && <PeopleSheet current={current} onClose={() => setManaging(false)} />}
    </div>
  );
}
