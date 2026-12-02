async function req(path, opts = {}) {
  const res = await fetch(`/api${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

export const api = {
  meta: () => req('/meta'),
  list: (params = {}) => req(`/inbound?${new URLSearchParams(Object.entries(params).filter(([, v]) => v))}`),
  get: id => req(`/inbound/${id}`),
  create: body => req('/inbound', { method: 'POST', body }),
  update: (id, body) => req(`/inbound/${id}`, { method: 'PATCH', body }),
  retriage: id => req(`/inbound/${id}/retriage`, { method: 'POST' }),
  health: () => req('/health'),
};
