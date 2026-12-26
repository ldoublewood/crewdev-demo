// 极简 DOM 替身：在没有浏览器的环境下加载并驱动 public/app.js，验证页面交互逻辑。

export class FakeElement {
  constructor(tagName) {
    this.tagName = String(tagName).toUpperCase();
    this.children = [];
    this.dataset = {};
    this.attributes = {};
    this.listeners = new Map();
    this.className = '';
    this.textContent = '';
    this.value = '';
    this.hidden = false;
    this.disabled = false;
    this.isContentEditable = false;
  }

  append(...nodes) {
    this.children.push(...nodes);
  }

  replaceChildren(...nodes) {
    this.children = [...nodes];
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }

  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null;
  }

  addEventListener(type, handler) {
    const handlers = this.listeners.get(type) ?? [];
    handlers.push(handler);
    this.listeners.set(type, handlers);
  }

  // 触发元素上的事件（如 click），event.target 指向元素本身
  dispatch(type, event = {}) {
    for (const handler of this.listeners.get(type) ?? []) {
      handler({ type, target: this, preventDefault() {}, ...event });
    }
  }
}

export function createFakeDocument() {
  const elements = new Map();
  const docListeners = new Map();

  const register = (id, tagName, props = {}) => {
    const element = new FakeElement(tagName);
    Object.assign(element, props);
    elements.set(id, element);
    return element;
  };

  // 与 public/index.html 对应的页面元素
  register('board', 'div');
  register('score', 'strong', { textContent: '0' });
  register('game-status', 'p');
  register('nickname', 'input', { value: '' });
  register('new-game', 'button');
  register('submit-area', 'div', { hidden: true });
  register('submit-status', 'p');
  register('submit-retry', 'button', { hidden: true });
  register('leaderboard', 'ol');
  register('leaderboard-status', 'p');
  register('refresh-leaderboard', 'button');

  const document = {
    getElementById: (id) => elements.get(id) ?? null,
    createElement: (tagName) => new FakeElement(tagName),
    addEventListener(type, handler) {
      const handlers = docListeners.get(type) ?? [];
      handlers.push(handler);
      docListeners.set(type, handlers);
    },
    // 触发键盘事件；返回是否调用了 preventDefault
    pressKey(key, target = elements.get('board')) {
      let prevented = false;
      for (const handler of docListeners.get('keydown') ?? []) {
        handler({ type: 'keydown', key, target, preventDefault: () => { prevented = true; } });
      }
      return prevented;
    },
  };

  return document;
}

// 拼接元素及其子元素的文本，模拟浏览器中的可见文本
export function textOf(element) {
  if (!element) return '';
  if (element.textContent) return element.textContent;
  return element.children.map((child) => (typeof child === 'string' ? child : textOf(child))).join(' ');
}

export async function waitFor(predicate, { timeout = 3000, message = '等待条件超时' } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const result = await predicate();
    if (result) return result;
    if (Date.now() > deadline) throw new Error(message);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
