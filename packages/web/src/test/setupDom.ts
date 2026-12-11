/**
 * jsdom has no `CSS.escape`, which react-aria calls when an overlay (Modal,
 * Popover) mounts. Install the CSSOM algorithm only where it is missing.
 */
if (typeof globalThis.CSS === 'undefined') {
  Object.defineProperty(globalThis, 'CSS', { configurable: true, writable: true, value: {} });
}

if (typeof CSS.escape !== 'function') {
  CSS.escape = (value: string): string => {
    const text = String(value);
    let result = '';
    for (let index = 0; index < text.length; index++) {
      const code = text.charCodeAt(index);
      if (code === 0) {
        result += '�';
      } else if (
        (code >= 0x1 && code <= 0x1f) || code === 0x7f
        || (index === 0 && code >= 0x30 && code <= 0x39)
        || (index === 1 && code >= 0x30 && code <= 0x39 && text.charCodeAt(0) === 0x2d)
      ) {
        result += `\\${code.toString(16)} `;
      } else if (index === 0 && text.length === 1 && code === 0x2d) {
        result += `\\${text[index]}`;
      } else if (
        code >= 0x80 || code === 0x2d || code === 0x5f
        || (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)
      ) {
        result += text[index];
      } else {
        result += `\\${text[index]}`;
      }
    }
    return result;
  };
}
