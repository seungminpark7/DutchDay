/** 이스케이프가 끝난 HTML. `html` 태그로만 만든다. */
export class SafeHtml {
  readonly text: string;
  constructor(text: string) {
    this.text = text;
  }
}

export type HtmlValue = SafeHtml | string | number | null | readonly HtmlValue[];

const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (char) => ENTITIES[char] ?? '');

function render(value: HtmlValue): string {
  if (value instanceof SafeHtml) return value.text;
  if (value === null) return '';
  if (typeof value === 'object') return value.map(render).join('');
  return escapeHtml(String(value));
}

/** 끼워 넣는 값을 모두 이스케이프한다. 속성에 넣을 때는 반드시 큰따옴표로 감싼다. */
export function html(parts: TemplateStringsArray, ...values: HtmlValue[]): SafeHtml {
  return new SafeHtml(
    parts
      .map((part, index) => part + (index < values.length ? render(values[index]!) : ''))
      .join(''),
  );
}
