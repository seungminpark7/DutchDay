import { MAX_SAVED_ACCOUNTS } from '../../lib/preset-limits';
import { accountLabel, putAccount, removeAccount } from '../../lib/saved-account';
import type { SavedAccount } from '../../lib/saved-account';
import { useAccount, usePresets, useTask } from '../hooks';
import { savedAccounts } from '../services';
import { showToast } from '../toasts';
import { ConfirmButton } from './Confirm';
import { Button, ErrorText, PRESS } from './ui';

/**
 * 저장한 계좌를 골라 폼에 넣는다. 대표 계좌가 맨 위에 온다.
 * loadOnly 면 계좌마다 한 줄 전체가 불러오기 버튼이고, 대표 지정과 삭제는 없다.
 */
export function SavedAccountList({
  disabled,
  signedIn,
  onLoad,
  onRemoved,
  loadLabel = '불러오기',
  loadOnly = false,
}: {
  disabled: boolean;
  signedIn: boolean;
  onLoad: (saved: SavedAccount) => void;
  onRemoved?: (id: string) => void;
  /** 골라 폼에 넣는 버튼의 글. */
  loadLabel?: string;
  loadOnly?: boolean;
}) {
  const { value, loading, unreadable } = usePresets(savedAccounts);
  const { busy, error, run } = useTask();
  const syncing = useAccount().busy;
  if (loadOnly && (unreadable || (loading && !syncing))) {
    return (
      <p role="alert" className="text-sm font-semibold text-send">
        계정에 저장한 계좌를 불러오지 못했어요. 아래에 직접 적어 주세요.
      </p>
    );
  }
  if (loading) {
    return (
      <p role="status" className="text-sm text-sub">
        계정에 저장한 계좌를 불러오는 중…
      </p>
    );
  }
  if (unreadable) {
    return (
      <p role="alert" className="text-sm font-semibold text-send">
        계정에 저장한 계좌를 읽지 못했어요. 다시 저장하면 새 내용으로 바뀌어요.
      </p>
    );
  }
  if (value.length === 0) return null;
  if (loadOnly) {
    return (
      <div className="flex flex-col gap-2">
        <p className="text-sm font-semibold text-sub">저장한 계좌에서 불러오기</p>
        <ul aria-label="저장한 계좌" className="flex flex-col gap-2">
          {value.map((saved) => (
            <li key={saved.id}>
              <button
                type="button"
                disabled={disabled}
                className={`flex min-h-14 w-full items-center gap-3 rounded-xl border border-line bg-card px-3 py-2 text-left ${PRESS}`}
                onClick={() => onLoad(saved)}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold">{accountLabel(saved)}</span>
                  <span className="block truncate text-sm text-sub">
                    {saved.bank} · {saved.holder}
                    {saved.kakaopayLink !== '' && ' · 카카오페이'}
                  </span>
                </span>
                <span className="shrink-0 text-[15px] font-semibold text-accent">{loadLabel}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    );
  }
  const place = signedIn ? '내 계정' : '이 기기';
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm font-semibold text-sub">
        저장한 계좌 {value.length}/{MAX_SAVED_ACCOUNTS}
      </p>
      <ul aria-label="저장한 계좌" className="flex flex-col gap-2">
        {value.map((saved) => {
          const label = accountLabel(saved);
          return (
            <li
              key={saved.id}
              aria-label={label}
              className="flex flex-col gap-2 rounded-xl border border-line bg-card p-3"
            >
              <p className="font-semibold">
                {label}
                {saved.isDefault && (
                  <span className="ml-2 text-xs font-bold text-accent">대표 계좌</span>
                )}
                <span className="block text-sm font-normal text-sub">
                  {saved.bank} · {saved.holder}
                  {saved.kakaopayLink !== '' && ' · 카카오페이'}
                </span>
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  className="shrink-0 whitespace-nowrap"
                  disabled={disabled || busy}
                  aria-label={`${label} ${loadLabel}`}
                  onClick={() => onLoad(saved)}
                >
                  {loadLabel}
                </Button>
                {!saved.isDefault && (
                  <Button
                    variant="plain"
                    className="shrink-0 whitespace-nowrap"
                    disabled={disabled || busy}
                    aria-label={`${label} 대표로 지정`}
                    onClick={() =>
                      void run(() =>
                        savedAccounts.change((now) => {
                          const target = now.find((item) => item.id === saved.id);
                          return target ? putAccount(now, { ...target, isDefault: true }) : now;
                        }),
                      )
                    }
                  >
                    대표로 지정
                  </Button>
                )}
                <ConfirmButton
                  variant="danger"
                  className="shrink-0 whitespace-nowrap"
                  disabled={disabled || busy}
                  aria-label={`${label} ${signedIn ? '계정에서 삭제' : '기기에서 삭제'}`}
                  question={`${place}에 저장한 계좌를 지울까요? 방에 등록한 계좌는 남아요.`}
                  confirmLabel="지우기"
                  onConfirm={() =>
                    void run(() =>
                      savedAccounts.change((now) => removeAccount(now, saved.id)),
                    ).then((ok) => {
                      if (!ok) return;
                      onRemoved?.(saved.id);
                      showToast('저장한 계좌를 삭제했어요.');
                    })
                  }
                >
                  {signedIn ? '계정에서 삭제' : '기기에서 삭제'}
                </ConfirmButton>
              </div>
            </li>
          );
        })}
      </ul>
      <ErrorText>{error}</ErrorText>
    </div>
  );
}
