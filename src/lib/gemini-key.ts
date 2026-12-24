/**
 * 사용자가 직접 등록한 Gemini API 키. 등록하면 사용 코드 없이 영수증 인식과 말로 적기를 쓴다.
 * 서버에는 인식을 부르는 요청의 헤더로만 보낸다. 서버는 그 요청에만 쓰고 로그에 남기지 않는다.
 */
export const GEMINI_KEY_HEADER = 'X-Gemini-Api-Key';
export const GEMINI_KEY_PAGE = 'https://aistudio.google.com/apikey';
export const GEMINI_KEY_MAX = 200;

/** Google 이 앞글자와 길이를 바꿔 왔으므로 헤더에 실을 수 있는 한 덩어리의 글자인지만 본다. */
export const isGeminiKey = (value: unknown): value is string =>
  typeof value === 'string' && /^[\x21-\x7e]{20,200}$/.test(value);

/** 저장할 수 없으면 까닭. 앞뒤 공백은 붙여넣을 때 흔히 섞이므로 뗀 값을 본다. */
export function geminiKeyProblem(input: string): string | null {
  const key = input.trim();
  if (key === '') return 'API 키를 붙여넣어 주세요.';
  return isGeminiKey(key) ? null : 'API 키 형식이 아니에요. 공백 없이 전체를 복사해 주세요.';
}

/** 'AIza...0000'. 등록한 키를 알아볼 만큼만 보인다. */
export const maskGeminiKey = (key: string): string => `${key.slice(0, 4)}...${key.slice(-4)}`;

/** 서버가 알려 준 상태(방 조회 또는 /api/ocr/status). */
export interface AutoFillStatus {
  readonly ocr_enabled?: boolean;
  readonly voice_enabled?: boolean;
  readonly ocr_requires_code?: boolean;
}

/**
 * 영수증·음성 버튼을 보일지와 사용 코드를 물을지. 내 키가 있으면 서버에 키나 사용 코드가 없어도 쓴다.
 * 서버의 상태를 모르면(연결 없음) 보이지 않는다.
 */
export function autoFillAccess(status: AutoFillStatus | null, ownKey: string) {
  const own = ownKey !== '' && status !== null;
  return {
    enabled: own || status?.ocr_enabled === true,
    voice: own || status?.voice_enabled === true,
    requiresCode: !own && status?.ocr_requires_code === true,
  };
}
