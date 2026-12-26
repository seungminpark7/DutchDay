/**
 * '같은 금액 묶어 보기'의 마지막 선택. 단톡방 글과 정산표 이미지가, 방과 빠른 정산이 함께 쓴다.
 * 바꾸는 일은 account-sync.ts 의 changeGrouping 이 한다.
 *
 * 로그인하지 않았으면 이 기기의 값이다. 로그인하면 계정의 값을 accountGroupAmounts 에 적어 두고 쓰며,
 * 계정에 저장한 적이 없으면 이 기기의 값을 그대로 쓴다. 새 방 기본 설정과 따로 보내므로, 정산 화면에서
 * 바꿔도 이 기기의 다른 설정은 계정에 올라가지 않는다.
 */
import { STORAGE_KEYS } from './storage';
import type { JsonStorage } from './storage';

/** 바꾼 적이 없거나 읽지 못하면 켠다. */
export const loadGrouping = (storage: JsonStorage): boolean =>
  (storage.read(STORAGE_KEYS.accountGroupAmounts) ?? storage.read(STORAGE_KEYS.groupAmounts)) !==
  false;

/** 이 기기에만 끈 선택이 있는지. */
export const hasLocalGrouping = (storage: JsonStorage): boolean =>
  storage.read(STORAGE_KEYS.groupAmounts) === false;
