import { DESIGN_IMAGE_TYPES } from '@qa/core';

/**
 * One line about an endpoint; `file` for those that answer with something other than JSON, `sends` for
 * those that take something else.
 */
export type Wording = string | { text: string; file?: string; sends?: readonly string[] };

export interface Section {
  name: string;
  about: string;
  /** By controller (without “Controller”) and handler. */
  endpoints: Record<string, Record<string, Wording>>;
}

const CSV = 'text/csv';
const csv = (text: string): Wording => ({ text, file: CSV });

/**
 * The words of the API reference, in the order it is read. A new endpoint needs its line here: the
 * test names the ones without.
 */
export const SECTIONS: readonly Section[] = [
  {
    name: 'Signing in',
    about: 'Accounts and sessions.',
    endpoints: {
      Auth: {
        register: 'Create an account with a workspace of its own, and sign in',
        login: 'Sign in',
        me: 'The person signed in, their workspaces, and how long things are kept',
        refresh: 'Replace the session’s token by a new one',
        logout: 'Sign out; also clears the cookie of a session that has ended',
      },
      Account: {
        update: 'Change your name',
        changePassword: 'Change your password; other devices are signed out',
        forgotPassword: 'Send a link to choose a new password, if the address has an account',
        resetPassword: 'Choose a new password with the token of that link',
        delete: 'Delete your account at once',
      },
    },
  },
  {
    name: 'Workspaces',
    about: 'A workspace holds projects and the people who work on them.',
    endpoints: {
      Organizations: {
        list: 'Workspaces of the person signed in',
        create: 'Create a workspace and become its owner',
        get: 'A workspace',
        update: 'Rename a workspace',
        listMembers: 'People in a workspace',
        addMember: 'Add someone who has an account',
        updateMember: 'Change someone’s role',
        removeMember: 'Remove someone from the workspace',
      },
      WorkspaceDeletion: {
        delete: 'Delete a workspace: closed at once, erased after the grace period',
      },
      Invitations: {
        list: 'Invitations that are still open',
        create: 'Invite someone by email',
        revoke: 'Withdraw an invitation',
      },
      InvitationAccept: {
        preview: 'What an invitation is for, by the token in its link',
        accept: 'Join the workspace as the person signed in',
      },
      AuditLog: {
        list: 'What happened in the workspace, newest first',
        people: 'People to filter the audit log by',
        export: csv('Audit log entries that match the filters'),
      },
    },
  },
  {
    name: 'Plan and billing',
    about: 'What the workspace may use, and its subscription where plans are sold.',
    endpoints: {
      Plans: { get: 'The plan, what it covers, and this month’s use in all and per store' },
      Billing: {
        get: 'The subscription and the plans on offer',
        checkout: 'Open the payment page for a plan',
        confirm: 'Apply a finished payment, without waiting for the provider’s message',
        changePlan: 'Open the payment provider’s page to change the plan',
        manage: 'Open the payment provider’s page for invoices, payment method and cancelling',
      },
    },
  },
  {
    name: 'Projects',
    about: 'A project is one store: its address, settings and everything found about it.',
    endpoints: {
      Projects: {
        list: 'Projects of the workspace',
        create: 'Add a store',
        get: 'A project and its settings',
        overview: 'Scores, open issues and the latest audits of a project',
        update: 'Change a project’s name, address or settings, or archive it',
        remove: 'Delete a project: closed at once, erased after the grace period',
        verification: 'How to prove the domain is yours, and whether it has been proven',
        checkVerification: 'Look for the proof now',
      },
      DeletedProjects: {
        list: 'Deleted projects that can still be brought back',
        restore: 'Bring a deleted project back',
      },
    },
  },
  {
    name: 'Audits',
    about: 'An audit runs the chosen modules against a store, in the background.',
    endpoints: {
      TestRuns: {
        create: 'Start an audit',
        list: 'Audits of every project, newest first',
        listForProject: 'Audits of a project, newest first',
        export: csv('A project’s audits with their scores'),
        get: 'An audit: its state, jobs and settings',
        streamProgress:
          'Progress as server-sent events (`progress`, `heartbeat`) until the audit has ended',
        cancel: 'Stop an audit',
        retry: 'Start the same audit again',
      },
    },
  },
  {
    name: 'Results',
    about: 'What an audit found, by module.',
    endpoints: {
      Results: {
        run: 'Scores and a summary of each module',
        comparison: 'What changed since the previous audit, or since the one given',
        module: 'A module’s checks and what they found',
        exportChecks: csv('A module’s checks'),
      },
      Pages: {
        list: 'Pages the crawl found',
        export: csv('All pages with what was read from them'),
        get: 'A page: its history, metadata, links and issues',
      },
      UiCaptures: {
        list: 'Pages rendered at each screen size',
        export: csv('What the UI checks measured'),
        detail: 'A rendered page: findings with their place, and what changed',
        image: {
          text: 'Its screenshot, the baseline’s, or the two compared',
          file: 'image/webp',
        },
        acceptBaseline: 'Take this screenshot as the one to compare with from now on',
      },
      UxResults: {
        list: 'Shopping journeys and how each step went',
        export: csv('Journeys and their outcome'),
        image: { text: 'The screen at the end of a journey', file: 'image/webp' },
        video: { text: 'The recording of a failed journey', file: 'video/webm' },
      },
    },
  },
  {
    name: 'Issues',
    about: 'A problem found by an audit, followed from audit to audit until it is gone.',
    endpoints: {
      Issues: {
        list: 'Issues of the workspace or a project, filtered and sorted',
        export: csv('Issues that match the filters'),
        get: 'An issue with its evidence, history and comments',
        update: 'Change status, severity or who looks after it',
        bulkStatus: 'Change the status of several issues',
        comment: 'Comment on an issue',
      },
      IssueExplanation: { explain: 'Explain an issue in plain words (AI)' },
    },
  },
  {
    name: 'Store data',
    about: 'Products, stock, collections and articles, read from the store’s admin.',
    endpoints: {
      Store: {
        overview: 'The connection and what was read through it',
        startOAuth: 'Connect through the platform’s Shopify app: where to send the browser',
        connectWithClientCredentials: 'Connect with the keys of the store’s own app',
        connectWithToken: 'Connect with an Admin API token',
        disconnect: 'Disconnect, and erase what came through the connection',
        sync: 'Read the store’s data again',
        syncRuns: 'The latest times it was read',
        products: 'Products with their variants',
        collections: 'Collections',
        articles: 'Blog articles',
        pages: 'Pages written in the store’s admin',
        locations: 'Places that hold stock',
        export: csv('One kind of the store’s data'),
      },
      DescriptionSuggestion: { suggest: 'Suggest a better product description (AI)' },
      LinkSuggestions: {
        list: 'Links between pages that would help (AI)',
        decide: 'Accept or dismiss a suggested link',
      },
    },
  },
  {
    name: 'Design files',
    about: 'Figma files the store is compared with.',
    endpoints: {
      FigmaConnection: {
        get: 'The workspace’s connection to Figma, if there is one',
        connect: 'Connect with a personal access token',
        disconnect: 'Disconnect',
      },
      Design: {
        overview: 'A project’s design files and the frames chosen from them',
        addFile: 'Add a file by its address',
        sync: 'Read a file again',
        selectFrames: 'Choose the frames to compare',
        removeFile: 'Remove a file and its pictures',
        frameImage: { text: 'A frame as a picture', file: 'image/webp' },
      },
      DesignReferences: {
        setFrame: 'Compare a kind of page, at a screen size, with a frame',
        setScreenshot: {
          text: 'Compare it with a screenshot instead: the picture is the body',
          sends: DESIGN_IMAGE_TYPES,
        },
        applySuggestions: 'Take every frame suggested by its name and width',
        setPage: 'Choose the page of a kind that is compared, or leave it to the audit',
        remove: 'Stop comparing it',
        image: { text: 'A reference as a picture', file: 'image/webp' },
      },
    },
  },
  {
    name: 'Checks and automation',
    about: 'Which checks run and how strict they are, when audits run, and who hears about it.',
    endpoints: {
      Rules: {
        catalog: 'Every check the platform knows',
        list: 'The checks with a project’s settings',
        update: 'Set a check for a project: on or off, severity, limits',
        reset: 'Back to the check’s defaults',
      },
      Automation: {
        schedule: 'When a project is audited by itself',
        saveSchedule: 'Audit a project every day, week or month',
        removeSchedule: 'Stop auditing by itself',
        notifications: 'Who gets emails about a project, and about what',
        saveNotifications: 'Change who gets them',
      },
    },
  },
  {
    name: 'Reports',
    about: 'Audits as PDF, or as a page for people without an account.',
    endpoints: {
      Reports: {
        create: 'Make a PDF of an audit, in the background',
        list: 'An audit’s reports',
        download: { text: 'Download a report', file: 'application/pdf' },
        preview: { text: 'The report as a page', file: 'text/html' },
        createShareLink: 'Make a link that shows the report without an account',
        shareLinks: 'An audit’s links',
        revoke: 'Make a link stop working',
      },
      Share: { view: { text: 'The report behind a link', file: 'text/html' } },
    },
  },
  {
    name: 'AI',
    about: 'What AI costs the workspace, and how much it may.',
    endpoints: {
      Ai: {
        get: 'This month’s AI use, by task',
        updateBudget: 'Set the monthly budget, or go back to the default',
      },
    },
  },
  {
    name: 'Platform',
    about: 'For whoever runs the platform, and for services that call it.',
    endpoints: {
      Health: {
        live: 'The process runs',
        ready: 'Database and queue can be reached; 503 otherwise',
        all: 'The platform as a whole, for an uptime monitor; 503 with the reasons otherwise',
      },
      Operations: {
        queues: 'Every queue with its load, workers and failed jobs',
        failed: 'A queue’s failed jobs',
        retry: 'Give a failed job another try',
        discard: 'Remove a failed job',
      },
      Problems: { problems: 'What keeps the platform from doing its work, in words' },
      ClientErrors: { report: 'Errors of the web app, sent by itself' },
      Privacy: { get: 'What the privacy policy says about this deployment; 404 without one' },
      ShopifyPublic: {
        callback: 'Where Shopify sends the browser after an app was approved',
        webhook: 'Messages from Shopify, signed by it',
      },
      StripeWebhook: { receive: 'Messages from Stripe, signed by it' },
    },
  },
];
