/** 닉네임이 '총무'인 사람은 이름이 곧 직함이라 붙여 쓴다(총무님). 다른 이름은 띄어 쓴다(지영 님). */
export const withHonorific = (name: string): string => (name === '총무' ? '총무님' : `${name} 님`);

/** 총무가 누구인지 밝힐 때. 닉네임도 '총무'면 '총무(총무)'가 되지 않게 괄호를 뺀다. */
export const hostTitle = (name: string): string => (name === '총무' ? '총무' : `총무(${name})`);
