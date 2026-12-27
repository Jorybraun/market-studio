// Hosted Grok Build preview. CURSOR_APP_ID is set by the platform at publish.
export const hostedPreview = () => Boolean(process.env.CURSOR_APP_ID);

export const previewDirectory = () =>
  process.env.STUDIO_DIRECTORY || "/tmp/market-studio-preview";
