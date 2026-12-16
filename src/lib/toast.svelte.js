export const toastState = $state({ text: '', on: false });

let timer = null;

export function toast(text) {
  toastState.text = text;
  toastState.on = true;
  clearTimeout(timer);
  timer = setTimeout(() => {
    toastState.on = false;
  }, 1800);
}
