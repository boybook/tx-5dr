// The full icon packs under a distinct module id, so the bundler can lazy-load them
// apart from the named icons the app imports eagerly. See pluginIcons.ts.
declare module '@fortawesome/free-solid-svg-icons?plugin-icon-pack' {
  export * from '@fortawesome/free-solid-svg-icons';
}

declare module '@fortawesome/free-brands-svg-icons?plugin-icon-pack' {
  export * from '@fortawesome/free-brands-svg-icons';
}
