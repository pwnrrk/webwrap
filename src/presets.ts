/** A known web app that webwrap can wrap with sensible defaults. */
export interface Preset {
  name: string;
  url: string;
  /** Icon theme names, most preferred first. */
  icons: string[];
  /** Domains (and their subdomains) allowed to load inside the app window, e.g. auth providers. */
  hosts: string[];
  /** Freedesktop menu categories. */
  category: string;
}

const MICROSOFT_HOSTS = [
  'microsoft.com',
  'microsoftonline.com',
  'microsoftonline-p.com',
  'office.com',
  'office365.com',
  'office.net',
  'live.com',
  'cloud.microsoft',
  'sharepoint.com',
  'skype.com',
  'msauth.net',
  'msftauth.net',
  'msocdn.com',
  'windows.net',
  'azureedge.net',
];

const GOOGLE_HOSTS = ['google.com', 'gmail.com', 'gstatic.com', 'googleusercontent.com'];

/** Built-in presets keyed by the name used on the command line. */
export const PRESETS: Record<string, Preset> = {
  teams: {
    name: 'Microsoft Teams',
    url: 'https://teams.cloud.microsoft/',
    icons: ['teams', 'teams-for-linux'],
    hosts: MICROSOFT_HOSTS,
    category: 'Network;InstantMessaging;VideoConference;',
  },
  outlook: {
    name: 'Outlook',
    url: 'https://outlook.office.com/mail/',
    icons: ['ms-outlook', 'outlook-for-linux'],
    hosts: MICROSOFT_HOSTS,
    category: 'Office;Email;Network;',
  },
  messenger: {
    name: 'Messenger',
    url: 'https://www.messenger.com/',
    icons: ['fbmessenger', 'messenger', 'messengerfordesktop'],
    hosts: ['messenger.com', 'facebook.com'],
    category: 'Network;InstantMessaging;Chat;',
  },
  whatsapp: {
    name: 'WhatsApp',
    url: 'https://web.whatsapp.com/',
    icons: ['whatsapp', 'whatsapp-desktop'],
    hosts: ['whatsapp.com', 'whatsapp.net'],
    category: 'Network;InstantMessaging;Chat;',
  },
  slack: {
    name: 'Slack',
    url: 'https://app.slack.com/client',
    icons: ['slack', 'com.slack.Slack'],
    hosts: ['slack.com', 'slack-edge.com'],
    category: 'Network;InstantMessaging;Chat;',
  },
  discord: {
    name: 'Discord',
    url: 'https://discord.com/app',
    icons: ['discord', 'com.discordapp.Discord'],
    hosts: ['discord.com', 'discordapp.com', 'discordapp.net'],
    category: 'Network;InstantMessaging;Chat;',
  },
  telegram: {
    name: 'Telegram',
    url: 'https://web.telegram.org/k/',
    icons: ['telegram', 'org.telegram.desktop'],
    hosts: ['telegram.org'],
    category: 'Network;InstantMessaging;Chat;',
  },
  gmail: {
    name: 'Gmail',
    url: 'https://mail.google.com/',
    icons: ['gmail', 'web-google-gmail'],
    hosts: GOOGLE_HOSTS,
    category: 'Office;Email;Network;',
  },
  gcalendar: {
    name: 'Google Calendar',
    url: 'https://calendar.google.com/',
    icons: ['google-calendar', 'web-google-calendar'],
    hosts: GOOGLE_HOSTS,
    category: 'Office;Calendar;',
  },
  gmeet: {
    name: 'Google Meet',
    url: 'https://meet.google.com/',
    icons: ['google-meet'],
    hosts: GOOGLE_HOSTS,
    category: 'Network;VideoConference;',
  },
  notion: {
    name: 'Notion',
    url: 'https://www.notion.so/',
    icons: ['notion', 'Notion'],
    hosts: ['notion.so', 'notion.com'],
    category: 'Office;',
  },
  claude: {
    name: 'Claude',
    url: 'https://claude.ai/',
    icons: ['claude', 'claude-desktop'],
    hosts: ['claude.ai', 'anthropic.com'],
    category: 'Network;Utility;',
  },
};
