export const app = $state({
  route: { name: 'list' },
  docs: null,
  recent: [],
  list: { status: 'loading', error: null },
  doc: { status: 'idle', content: null, error: null, slug: null, version: null },
  annotations: [], // notes of the viewed version (loaded with the doc)
  events: [], // rollback events of the viewed document (History activity)
  modal: null, // { type: 'history' } | { type: 'toc' }
});
