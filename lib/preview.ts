// Hosted Grok Build preview. CURSOR_APP_ID is set by the platform at publish.
export const hostedPreview = () => Boolean(process.env.CURSOR_APP_ID);

// Always isolate hosted preview storage from any inherited operator workspace.
export const previewDirectory = () => "/tmp/market-studio-preview";
