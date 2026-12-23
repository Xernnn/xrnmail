import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { AppCommand, Draft, MailApi, ThreadRef } from '@shared/types'

const call = (channel: string, ...args: unknown[]): Promise<never> =>
  ipcRenderer.invoke(channel, ...args) as Promise<never>

const api: MailApi = {
  accounts: () => call('accounts'),
  addAccount: (account) => call('addAccount', account),
  startMicrosoft: (email, clientId) => call('startMicrosoft', email, clientId),
  finishMicrosoft: () => call('finishMicrosoft'),
  detectProvider: (email) => call('detectProvider', email),
  removeAccount: (id) => call('removeAccount', id),
  signInAgain: (email, secret) => call('signInAgain', email, secret),
  syncNow: () => call('syncNow'),
  overview: () => call('overview'),
  list: (query, limit) => call('list', query, limit),
  unsearched: (search) => call('unsearched', search),
  searchAgain: () => call('searchAgain'),
  thread: (account, thread, bins, remember, read) => call('thread', account, thread, bins, remember, read),
  clearRecent: () => call('clearRecent'),
  searches: () => call('searches'),
  rememberSearch: (search) => call('rememberSearch', search),
  forgetSearch: (search) => call('forgetSearch', search),
  settings: () => call('settings'),
  saveBatch: (batch) => call('saveBatch', batch),
  saveBackfill: (days) => call('saveBackfill', days),
  saveSummary: (summary) => call('saveSummary', summary),
  editSenders: (list, addresses, on) => call('editSenders', list, addresses, on),
  summarySenders: () => call('summarySenders'),
  mailRules: () => call('mailRules'),
  saveRule: (rule) => call('saveRule', rule),
  deleteRule: (id) => call('deleteRule', id),
  moveRule: (id, to) => call('moveRule', id, to),
  applyRule: (id) => call('applyRule', id),
  connectHub: (url, user, secret) => call('connectHub', url, user, secret),
  disconnectHub: () => call('disconnectHub'),
  share: () => call('share'),
  connectShare: (url, user, secret) => call('connectShare', url, user, secret),
  disconnectShare: () => call('disconnectShare'),
  beginEarly: () => call('beginEarly'),
  finishEarly: () => call('finishEarly'),
  allowRemoteImages: (allow) => call('allowRemoteImages', allow),
  act: (targets, action, undoable) => call('act', targets, action, undoable === true),
  undo: (token) => call('undo', token),
  snooze: (targets, until) => call('snooze', targets, until),
  unsnooze: (targets) => call('unsnooze', targets),
  remind: (message, until) => call('remind', message, until),
  remindThreads: (targets, until) => call('remindThreads', targets, until),
  unremind: (targets) => call('unremind', targets),
  pin: (targets, on) => call('pin', targets, on),
  mute: (targets, on) => call('mute', targets, on),
  block: (address) => call('block', address),
  unsubscribe: (message) => call('unsubscribe', message),
  subscriptions: () => call('subscriptions'),
  unsubscribed: () => call('unsubscribed'),
  sender: (account, address) => call('sender', account, address),
  clearSender: (account, address) => call('clearSender', account, address),
  setFocus: (address, focused) => call('setFocus', address, focused),
  rsvp: (message, answer) => call('rsvp', message, answer),
  contacts: (text) => call('contacts', text),
  saveAttachment: (message, index) => call('saveAttachment', message, index),
  saveAttachments: (message) => call('saveAttachments', message),
  openAttachment: (message, index) => call('openAttachment', message, index),
  look: (token) => call('look', token),
  showLook: (token) => call('showLook', token),
  closeLook: (token) => call('closeLook', token),
  popLook: (token) => call('popLook', token),
  saveLook: (token) => call('saveLook', token),
  openLookOutside: (token) => call('openLookOutside', token),
  details: (message) => call('details', message),
  original: (message) => call('original', message),
  saveOriginal: (message) => call('saveOriginal', message),
  copyAddress: (address) => call('copyAddress', address),
  faces: (addresses, lookUp) => call('faces', addresses, lookUp),
  choosePhoto: (account) => call('choosePhoto', account),
  removePhoto: (account) => call('removePhoto', account),
  photos: () => call('photos'),
  drafts: () => call('drafts'),
  draft: (id) => call('draft', id),
  openThreadWindow: (account, thread, bins) => call('openThreadWindow', account, thread, bins),
  openDraftWindow: (id) => call('openDraftWindow', id),
  letter: (token) => call('letter', token),
  replyToLetter: (token, kind) => call('replyToLetter', token, kind),
  showDraftWindow: (id) => call('showDraftWindow', id),
  createFolder: (account, name) => call('createFolder', account, name),
  startDraft: (start) => call('startDraft', start),
  saveDraft: (id, edit, base) => call('saveDraft', id, edit, base),
  holdDraft: (id, on) => call('holdDraft', id, on),
  discardDraft: (id, undoable) => call('discardDraft', id, undoable === true),
  undiscardDraft: (id) => call('undiscardDraft', id),
  pickFiles: (id) => call('pickFiles', id),
  addFile: (id, name, type, bytes, inline) => call('addFile', id, name, type, bytes, inline === true),
  draftPicture: (id, file) => call('draftPicture', id, file),
  removeFile: (id, file) => call('removeFile', id, file),
  send: (id, at) => call('send', id, at),
  sendAndArchive: (id) => call('sendAndArchive', id),
  unsend: (id) => call('unsend', id),
  saveProfile: (patch) => call('saveProfile', patch),
  openInGmail: (email, thread) => call('openInGmail', email, thread),
  openLink: (url) => call('openLink', url),
  mailLinks: () => call('mailLinks'),
  useForMailLinks: () => call('useForMailLinks'),
  version: () => call('version'),
  onCommand: (listener) => {
    const relay = (_event: IpcRendererEvent, command: AppCommand): void => listener(command)
    ipcRenderer.on('command', relay)
    return () => ipcRenderer.removeListener('command', relay)
  },
  onChanged: (listener) => {
    const relay = (_event: IpcRendererEvent): void => listener()
    ipcRenderer.on('changed', relay)
    return () => ipcRenderer.removeListener('changed', relay)
  },
  onLookClosed: (listener) => {
    const relay = (_event: IpcRendererEvent, token: string): void => listener(token)
    ipcRenderer.on('look-closed', relay)
    return () => ipcRenderer.removeListener('look-closed', relay)
  },
  onFetching: (listener) => {
    const relay = (_event: IpcRendererEvent, message: number, got: number, size: number): void => listener(message, got, size)
    ipcRenderer.on('fetching', relay)
    return () => ipcRenderer.removeListener('fetching', relay)
  },
  onFaces: (listener) => {
    const relay = (_event: IpcRendererEvent, again?: unknown): void => listener(again === true)
    ipcRenderer.on('faces', relay)
    return () => ipcRenderer.removeListener('faces', relay)
  },
  onLeaving: (listener) => {
    const relay = (_event: IpcRendererEvent): void => listener()
    ipcRenderer.on('leaving', relay)
    return () => ipcRenderer.removeListener('leaving', relay)
  },
  onCompose: (listener) => {
    const relay = (_event: IpcRendererEvent, draft: Draft): void => listener(draft)
    ipcRenderer.on('compose', relay)
    return () => ipcRenderer.removeListener('compose', relay)
  },
  onOpenThread: (listener) => {
    const relay = (_event: IpcRendererEvent, ref: ThreadRef): void => listener(ref)
    ipcRenderer.on('open-thread', relay)
    return () => ipcRenderer.removeListener('open-thread', relay)
  },
  takeLink: () => call('takeLink'),
  onLink: (listener) => {
    const relay = (_event: IpcRendererEvent): void => listener()
    ipcRenderer.on('link', relay)
    return () => ipcRenderer.removeListener('link', relay)
  }
}

contextBridge.exposeInMainWorld('mail', api)
