/**
 * 输入法（IME）组合输入的判断：纯逻辑，供所有"按 Enter 提交"的输入框共用。
 *
 * 用中文、日文输入法时，Enter 是用来确认拼音候选的，不是提交。浏览器会在这次按键上带
 * `isComposing === true`；部分浏览器（如 Safari）在组合刚结束的那次按键上 `isComposing` 已是 false，
 * 但 `keyCode` 仍是 229，所以两个标记都要判断。漏掉任何一个，用户在输入框里按 Enter 选字，
 * 话就被发出去了（或标题被半截拼音改掉）。
 *
 * 结构化类型（不依赖 React）：React 的 KeyboardEvent 直接满足它，也方便在 node 里单测。
 */
export interface KeyEventLike {
  key: string;
  shiftKey?: boolean;
  /** 已废弃，但 229 这个标记目前仍是 Safari 等浏览器识别"组合中"的唯一线索 */
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean };
}

/** 这次按键是否发生在输入法组合输入中（此时 Enter 属于输入法，不能当作提交） */
export function isImeComposing(e: KeyEventLike): boolean {
  return e.nativeEvent?.isComposing === true || e.keyCode === 229;
}

/** 单独的 Enter（不带 Shift、不在输入法组合中）：聊天输入框的"提交"手势；Shift+Enter 留给换行 */
export function isSubmitEnter(e: KeyEventLike): boolean {
  return e.key === 'Enter' && !e.shiftKey && !isImeComposing(e);
}

/** 单行输入框（重命名等）里的"确认"手势：Enter 且不在输入法组合中（Shift 不影响） */
export function isConfirmEnter(e: KeyEventLike): boolean {
  return e.key === 'Enter' && !isImeComposing(e);
}
