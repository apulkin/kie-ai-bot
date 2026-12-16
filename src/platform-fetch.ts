// Встроенный fetch в Workers нельзя вызывать как метод чужого объекта:
// deps.fetchFn(...) с fetchFn = fetch падает с «Illegal invocation».
// Обёртка всегда вызывает fetch от глобального объекта.
export const platformFetch: typeof fetch = (input, init) => fetch(input, init);
