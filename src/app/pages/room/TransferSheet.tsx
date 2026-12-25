/**
 * 송금 시트. 열자마자 송금 정보를 받아 두어, 누르는 순간 복사할 수 있게 한다(iOS 는 사용자 동작
 * 안에서만 복사를 허용한다). 전체 계좌번호는 이 컴포넌트의 상태에만 있고 어디에도 저장하지 않는다.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { formatDigits, parseAmount } from '../../../lib/amount';
import { ApiError } from '../../../lib/api';
import type { TransferSheetView } from '../../../lib/api-types';
import { recentChangeNotice, tossUrl, transferClipboard } from '../../../lib/banks';
import { formatWon } from '../../../lib/format';
import { createToken } from '../../../lib/ids';
import { isKakaoPayLink } from '../../../lib/kakaopay';
import { withHonorific } from '../../../lib/names';
import { memberName } from '../../../lib/room-view';
import { copyNow } from '../../clipboard';
import { AmountInput } from '../../components/AmountInput';
import { CopyButton } from '../../components/CopyButton';
import { Sheet } from '../../components/Sheet';
import { PayQr, qrMethod } from '../../components/PayQr';
import type { QrMethod } from '../../components/PayQr';
import { BUTTON_STYLES, Button, Chip, ErrorText, PRESS, Won } from '../../components/ui';
import { api } from '../../services';
import type { RoomSession } from './session';
import { writeMessage } from './useRoom';

/** 보냈는지 묻는 동안의 값. 연결이 끊겨 다시 눌러도 같은 요청이 되도록 ID 를 붙여 둔다. */
interface Asking {
  /** 물을 때 보여 준 남은 금액. 그보다 많이는 적지 못한다. */
  readonly offered: number;
  /** 실제로 보낸 금액. 나눠 보냈으면 고친다. */
  readonly text: string;
  readonly opId: string;
  readonly transferId: string;
}

const asking = (offered: number, text = formatDigits(String(offered))): Asking => ({
  offered,
  text,
  opId: createToken(),
  transferId: createToken(),
});

export function TransferSheet({
  session: { roomId, view, keys, refresh },
  from,
  to,
  onClose,
  onNotice,
}: {
  session: RoomSession;
  from: string;
  to: string;
  onClose: () => void;
  onNotice: (message: string) => void;
}) {
  const [loaded, setLoaded] = useState<{ sheet: TransferSheetView; at: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [question, setQuestion] = useState<Asking | null>(null);
  const [busy, setBusy] = useState(false);
  /** 마주 앉아 있으면 상대에게 QR 을 보여 준다. */
  const [showQr, setShowQr] = useState(false);
  const [pickedQr, setPickedQr] = useState<QrMethod | null>(null);
  const running = useRef(false);
  /** 토스·카카오페이를 열며 복사한 금액. 돌아오면 이 금액을 보냈는지 묻는다. */
  const opened = useRef<number | null>(null);
  const { inviteKey, hostKey } = keys;

  const load = useCallback(
    () =>
      api.getTransferSheet(roomId, { inviteKey, hostKey }).then(
        (sheet) => setLoaded({ sheet, at: Date.now() }),
        (caught: unknown) => setError(writeMessage(caught)),
      ),
    [roomId, inviteKey, hostKey],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const onReturn = (): void => {
      const amount = opened.current;
      if (amount === null || document.visibilityState !== 'visible') return;
      opened.current = null;
      setQuestion(asking(amount));
    };
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('focus', onReturn);
    return () => {
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('focus', onReturn);
    };
  }, []);

  const sheet = loaded?.sheet;
  // 묻기 전에 방이 바뀌면 계좌와 금액을 다시 받는다. 묻는 중에는 보던 revision 을 지켜 409 로 막는다.
  const stale = sheet !== undefined && view.room.revision > sheet.revision;
  useEffect(() => {
    if (stale && !question && opened.current === null) void load();
  }, [stale, question, load]);
  const line = sheet?.transfers.find(
    (item) => item.from_member_id === from && item.to_member_id === to,
  );
  const account = sheet?.accounts.find((item) => item.member_id === to);
  const kakao = sheet?.kakaopay.find((item) => item.member_id === to);
  // 서버도 검사하지만, 여는 순간에 한 번 더 확인한다.
  const kakaoLink = kakao && isKakaoPayLink(kakao.link) ? kakao.link : null;
  const amount = line?.remaining_krw ?? 0;
  const fromName = memberName(view.members, from);
  const toName = memberName(view.members, to);
  const sentAmount = question ? (parseAmount(question.text) ?? 0) : 0;
  const problem =
    question === null
      ? null
      : sentAmount <= 0
        ? '보낸 금액을 적어 주세요.'
        : sentAmount > question.offered
          ? `남은 금액 ${formatWon(question.offered)}까지만 적을 수 있어요.`
          : null;
  const url = account && amount > 0 ? tossUrl(account.bank_name, account.account_no, amount) : null;
  const qrKakaoLink = amount > 0 ? kakaoLink : null;
  /** 보여 줄 수 있는 QR 이 있으면 그중 지금 것. */
  const method = qrMethod(url, qrKakaoLink, pickedQr);
  const qr = showQr && method !== null;
  const showKakao = !qr && kakaoLink !== null && amount > 0;
  const kakaoQr = qr && method === 'kakaopay';
  // 지금 보이는 수단이 바뀐 때를 알린다.
  const changed = loaded
    ? recentChangeNotice(
        kakaoQr ? null : (account?.account_updated_at ?? null),
        showKakao || kakaoQr ? (kakao?.updated_at ?? null) : null,
        loaded.at,
      )
    : null;
  const sender = view.settlement.balances.find((row) => row.member_id === from);

  const record = async (): Promise<void> => {
    if (running.current || !sheet || !question || problem !== null) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      // 송금 정보를 받은 뒤 방이 바뀌었으면 409 가 난다(두 사람이 같은 송금을 기록하지 않게).
      await api.createTransfer(
        roomId,
        keys,
        { opId: question.opId, revision: sheet.revision },
        {
          transfer_id: question.transferId,
          from_member_id: from,
          to_member_id: to,
          amount_krw: sentAmount,
          transfer_type: 'settlement',
        },
      );
      await refresh();
      onNotice('송금을 기록했어요. 총무가 확인하면 완료돼요.');
      onClose();
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'REVISION_CONFLICT') {
        await Promise.all([load(), refresh()]);
        setQuestion(asking(question.offered, question.text));
        setError('방 내용이 바뀌었어요. 최신 상태를 확인하고 다시 눌러 주세요.');
      } else {
        setError(writeMessage(caught));
      }
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  return (
    <Sheet title={`${fromName} → ${toName}`} onClose={onClose}>
      {!loaded && !error && <p role="status">송금 정보를 불러오는 중…</p>}
      {!loaded && error && (
        <Button
          onClick={() => {
            setError(null);
            void load();
          }}
        >
          다시 불러오기
        </Button>
      )}
      {loaded && !question && (
        <>
          <p className="text-3xl font-bold">
            <Won amount={amount} />
          </p>
          {amount === 0 && <p role="status">더 보낼 금액이 없어요. 송금 기록을 확인해 주세요.</p>}
          {line && line.pending_krw > 0 && (
            <p className="font-semibold text-send">
              이미 <Won amount={line.pending_krw} />이 확인 대기 중이에요.
            </p>
          )}
          {method !== null && (
            <div role="group" aria-label="보기" className="grid grid-cols-2 gap-2">
              <Chip selected={!qr} onClick={() => setShowQr(false)}>
                송금 · 복사
              </Chip>
              <Chip selected={qr} onClick={() => setShowQr(true)}>
                QR 보여주기
              </Chip>
            </div>
          )}
          {qr ? null : account ? (
            <div className="flex flex-col gap-1 rounded-xl bg-page p-3">
              <p className="font-bold">
                {account.bank_name} {account.account_no}
              </p>
              <p>예금주 {account.account_holder}</p>
              {changed === null && (
                <p className="text-sm font-semibold text-send">보내기 전 이름을 확인해 주세요.</p>
              )}
            </div>
          ) : (
            <p className="rounded-xl bg-page p-3">
              {withHonorific(toName)}의 계좌가 아직 없어요.{' '}
              {kakaoLink
                ? '카카오페이로 보내 주세요.'
                : '총무에게 등록을 부탁하거나 직접 물어봐 주세요.'}
            </p>
          )}
          {changed !== null && (
            <p role="alert" className="text-sm font-semibold text-send">
              {changed}
            </p>
          )}
          {qr && (
            <PayQr
              tossLink={url}
              kakaoLink={qrKakaoLink}
              picked={pickedQr}
              onPick={setPickedQr}
              amountKrw={amount}
            >
              {(shown) => (
                <>
                  <p className="font-semibold">
                    {fromName} → {toName}
                  </p>
                  {shown === 'toss' && account && (
                    <p className="text-sm">
                      {account.bank_name} · 예금주 {account.account_holder}
                    </p>
                  )}
                  {sender && (
                    <p className="text-sm text-sub">
                      {fromName}: 낸 돈 <Won amount={sender.paid_krw} /> · 분담{' '}
                      <Won amount={sender.share_krw} />
                      {sender.sent_krw > 0 && (
                        <>
                          {' '}
                          · 보낸 돈 <Won amount={sender.sent_krw} />
                        </>
                      )}
                    </p>
                  )}
                </>
              )}
            </PayQr>
          )}
          {!qr && account && url && (
            <a
              href={url}
              className={`flex items-center justify-center rounded-xl px-4 ${PRESS} active:scale-[0.98] ${BUTTON_STYLES.primary}`}
              onClick={() => {
                // 링크가 열리기 전에 먼저 복사한다.
                copyNow(transferClipboard(account.bank_name, account.account_no, amount));
                opened.current = amount;
              }}
            >
              토스로 송금
            </a>
          )}
          {showKakao && (
            <>
              <a
                href={kakaoLink}
                target="_blank"
                rel="noreferrer noopener"
                className={`flex items-center justify-center rounded-xl px-4 ${PRESS} active:scale-[0.98] ${BUTTON_STYLES.secondary}`}
                onClick={() => {
                  copyNow(String(amount));
                  opened.current = amount;
                }}
              >
                카카오페이로 송금
              </a>
              <p className="text-sm text-sub">
                누르면 금액 <Won amount={amount} />을 복사해요. 카카오페이에서 붙여넣어 주세요.
              </p>
            </>
          )}
          {!qr && account && <CopyButton label="계좌번호 복사" text={account.account_no} />}
          {!qr && amount > 0 && <CopyButton label="금액 복사" text={String(amount)} />}
          {amount > 0 && <Button onClick={() => setQuestion(asking(amount))}>송금했어요</Button>}
        </>
      )}
      {question && (
        <div role="alertdialog" aria-label="보냈나요?" className="flex flex-col gap-3">
          <p className="text-xl font-bold">보냈나요?</p>
          <p>
            {withHonorific(toName)}에게 보낼 남은 금액 <Won amount={question.offered} />
          </p>
          <fieldset disabled={busy}>
            <AmountInput
              large
              label="보낸 금액"
              value={question.text}
              onChange={(text) => {
                if (text === question.text) return;
                setError(null);
                // 금액이 다르면 다른 요청이므로 ID 를 새로 만든다.
                setQuestion(asking(question.offered, text));
              }}
              onEnter={() => void record()}
            />
          </fieldset>
          {problem === null ? (
            <p className="text-sm text-sub">나눠 보냈으면 보낸 만큼만 적어 주세요.</p>
          ) : (
            <ErrorText>{problem}</ErrorText>
          )}
          {line && line.pending_krw > 0 && (
            <p className="font-semibold text-send">
              이미 <Won amount={line.pending_krw} />이 확인 대기 중이에요. 같은 송금이면 기록하지
              마세요.
            </p>
          )}
          {line?.remaining_krw !== question.offered && (
            <p className="font-semibold text-send">
              지금 남은 금액은 <Won amount={line?.remaining_krw ?? 0} />
              이에요.
            </p>
          )}
          <Button
            variant="primary"
            disabled={busy || problem !== null}
            onClick={() => void record()}
          >
            {busy ? '기록 중…' : '네, 보냈어요'}
          </Button>
          <Button variant="plain" disabled={busy} onClick={() => setQuestion(null)}>
            아직이요
          </Button>
        </div>
      )}
      <ErrorText>{error}</ErrorText>
    </Sheet>
  );
}
