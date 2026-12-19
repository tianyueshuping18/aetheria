/** 极简事件总线：跨模块通信一律走这里，避免 import 循环。 */
const map = new Map();

export const bus = {
  on(name, fn) {
    let arr = map.get(name);
    if (!arr) { arr = []; map.set(name, arr); }
    arr.push(fn);
    return () => bus.off(name, fn);
  },
  once(name, fn) {
    const off = bus.on(name, (p) => { off(); fn(p); });
    return off;
  },
  off(name, fn) {
    const arr = map.get(name);
    if (!arr) return;
    const i = arr.indexOf(fn);
    if (i >= 0) arr.splice(i, 1);
  },
  emit(name, payload) {
    const arr = map.get(name);
    if (!arr) return;
    for (let i = 0; i < arr.length; i++) {
      try { arr[i](payload); } catch (e) { console.error('[bus]', name, e); }
    }
  },
  clear() { map.clear(); }
};
