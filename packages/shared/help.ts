// REQ-0098: the features that have a Help page. The server accepts only these ids in the "hidden" list.
export const HELP_FEATURES = [
  { id: 'ct', name: 'Control Tower' }, { id: 'tc', name: 'TC' }, { id: 'kt', name: 'Key-tagger' }, { id: 'rd', name: 'Rusty-design' },
  { id: 'gt', name: 'Git-tracker' }, { id: 'bp', name: 'Blue-Print' }, { id: 'sc', name: 'Security-checker' },
  { id: 'safe-room', name: 'Safe-room' }, { id: 'api-factory', name: 'API-Factory' },
] as const;
export type HelpFeature = typeof HELP_FEATURES[number]['id'];
