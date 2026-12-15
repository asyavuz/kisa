// Things tests replace: the clock and outbound fetch (for Access keys).

export interface Deps {
  now(): number;
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export const defaultDeps: Deps = {
  now: () => Date.now(),
  fetch: (input, init) => fetch(input, init),
};
