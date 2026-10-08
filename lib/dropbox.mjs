import { assert } from './domain.mjs';

export async function dropboxToken(settings, fetchImpl = fetch) {
  let token = settings.DROPBOX_ACCESS_TOKEN;
  if (settings.DROPBOX_REFRESH_TOKEN) {
    assert(settings.DROPBOX_APP_KEY && settings.DROPBOX_APP_SECRET, 'Add the app key and app secret to use a refresh token.', 400);
    const response = await fetchImpl('https://api.dropboxapi.com/oauth2/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: settings.DROPBOX_REFRESH_TOKEN, client_id: settings.DROPBOX_APP_KEY, client_secret: settings.DROPBOX_APP_SECRET }), signal: AbortSignal.timeout(20000) });
    const data = await response.json();
    assert(response.ok && data.access_token, 'Dropbox could not refresh access. Check your app credentials and refresh token.', 400);
    token = data.access_token;
  }
  assert(token, 'Add a Dropbox access token or refresh credentials first.', 400);
  return token;
}

export async function checkDropbox(settings, fetchImpl = fetch) {
  const token = await dropboxToken(settings, fetchImpl);
  const response = await fetchImpl('https://api.dropboxapi.com/2/users/get_current_account', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: 'null', signal: AbortSignal.timeout(20000) });
  assert(response.ok, 'Dropbox connection failed. Check the token and account_info.read permission.', 400);
  const account = await response.json();
  return { connected: true, name: account.name?.display_name || 'Dropbox account' };
}
