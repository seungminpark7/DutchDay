import { describe, expect, it } from 'vitest';
import { syncedLabel } from '../format';
import { buildPersonalMessage } from '../messages';
import { hostTitle, withHonorific } from '../names';
import { AMY, sampleView } from './view-fixture';

describe('호칭', () => {
  it("이름이 '총무'면 붙여 쓰고 괄호를 뺀다", () => {
    expect(withHonorific('총무')).toBe('총무님');
    expect(withHonorific('지영')).toBe('지영 님');
    expect(hostTitle('총무')).toBe('총무');
    expect(hostTitle('지영')).toBe('총무(지영)');
  });

  it('개인 메시지에도 같은 호칭을 쓰고 1인칭은 없다', () => {
    const view = sampleView();
    const members = view.members.map((member) =>
      member.is_host ? { ...member, name: '총무' } : member,
    );
    const text = buildPersonalMessage({ ...view, members }, AMY, { payInfo: null });
    expect(text).toContain('민수 님 정산 내역');
    expect(text).toContain('- 총무님: 14,500원');
    expect(text).not.toContain('총무 님');
    expect(text).not.toMatch(/내가|나는|제가|저는|내 몫/);
  });
});

describe('동기화 시각', () => {
  const at = (day: number, hour: number, minute: number): number =>
    new Date(2026, 11, day, hour, minute).getTime();

  it('오전·오후로 적고, 오늘이 아니면 날짜를 붙인다', () => {
    const now = new Date(2026, 11, 23, 20, 0);
    expect(syncedLabel(at(23, 12, 30), now)).toBe('동기화 완료 · 오후 12:30');
    expect(syncedLabel(at(23, 0, 5), now)).toBe('동기화 완료 · 오전 12:05');
    expect(syncedLabel(at(22, 15, 9), now)).toBe('동기화 완료 · 12월 22일 오후 3:09');
  });
});
