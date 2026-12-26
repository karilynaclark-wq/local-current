import { Alert, Linking } from 'react-native';

/** "mysite.com/tickets" → "https://mysite.com/tickets". Null when it isn't a web link. */
export function webLink(raw?: string | null): string | null {
  const text = (raw ?? '').trim();
  if (!text || /\s/.test(text)) return null;
  const url = /^https?:\/\//i.test(text) ? text : /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(text) ? null : `https://${text}`;
  const host = url?.match(/^https?:\/\/([^/?#:]+)/i)?.[1];
  return url && host && /^([a-z0-9-]+\.)+[a-z]{2,}$/i.test(host) ? url : null;
}

/** Opens a link someone typed, even if they left off https://. */
export async function openLink(raw?: string | null) {
  const url = webLink(raw);
  try {
    if (!url) throw new Error('bad link');
    await Linking.openURL(url);
  } catch {
    Alert.alert("This link doesn't work", 'Message the business in the app and ask for the right one.');
  }
}
