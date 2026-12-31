<p align="center">
  <img src="resources/icon.svg" width="72" height="72" alt="">
</p>

<h1 align="center">xrnmail</h1>

All your mail accounts in one place, delivered in batches. Gmail, Outlook, Yahoo, iCloud or any IMAP
server sit side by side, and mail lands a few times a day instead of whenever someone sends it, with
the people who matter coming straight through. Or, with one switch, it all shows the moment it
arrives.

It's a full mail client: write, reply, archive, delete, snooze. Your mail stays on your laptop and with
your mail service, with no server of ours in between. Everything clever happens on your laptop.

It's laid out like a familiar Mac mail app, in its own code: a sidebar, a title and search across the
top, the list, and the reader with Reply and Forward at its foot. Which app that is, and what xrnmail
adds to it or leaves out, is under [Where it differs](#where-it-differs-from-edison-mail).

![The inbox in batches, with a thread open beside it](docs/screenshots/inbox.png)

*In batches: the next delivery and what's waiting sit over the list, and Deliver now lets it in early.
More pictures are under [Pictures](#pictures).*

Version 1.11.0, for Linux (an AppImage). Electron 44, React 19 and TypeScript, with
[imapflow](https://imapflow.com) for IMAP, nodemailer for SMTP and SQLite (`node:sqlite`) for the mail
kept on the laptop.

## What it does

- **Every account at once:** one inbox across services, or each on its own, with a colour for each,
  shown as a broad bar beside every row of a list they share and beside the subject of an open thread.
  Gmail keeps its labels and threads; other services get their folders, and threads worked out from
  the messages. Aliases work too, and a reply goes out from the address the mail came to.
- **As it arrives, or in batches:** one switch in Settings, Batches. As it arrives, new mail shows within
  seconds of your mail service having it, and so does what you do on your phone. In batches, new inbox
  mail waits for the next slot (09:00, 13:00, 17:00 by default), and waiting mail stays out of the
  list, threads and search until then. Mail with a sign-in code in it comes at once, and its notice has
  a button that copies the code. Switching keeps your times for coming back to. See
  [Live mail](#live-mail).
- **Straight through:** addresses or whole @domains that skip the wait, set in Settings or from a
  message's menu.
- **Deliver now:** works a set number of times a day, after a 30-second wait.
- **Writing:** reply, reply all, forward with attachments, formatting, signatures, templates, drafts
  that survive a restart, and addresses suggested from your mail. Signatures are as many as you like,
  written in Settings, Signatures with the composer's own toolbar, pictures and all (kept on this
  laptop and sent with the message, never hosted anywhere). Each address, an account's own or an alias,
  has its default; choosing another From in the composer brings its signature, and the Signature button
  there picks another or none. Cc Bcc shows a Reply-To field with them, for where replies are to go. A
  template can have a subject, which it gives a message that has none yet. A picture (PNG, JPEG, GIF or
  WebP) pasted or dropped goes into the words where the caret is, and is sent as a part of the message
  the words name, as mail apps send them; any other file is attached. Words that say a file is
  attached ("attached", "đính kèm") with none there are asked about once before they go. Send again, in
  a sent message's menu, opens it as a new one, filled in, to change and send; its words come back as
  plain text. A forward or a reply keeps the
  pictures of what it quotes in its words the same way. Replying starts from the buttons at the foot of
  a thread, in the composer, or the one beside each message, which replies to everyone on it if
  Settings, General say so. A reply quotes the message it answers, unless Settings, General say not to;
  a forward always carries it. A reply or forward closed as it opened, with nothing written, leaves no
  draft behind. Starting another closes the one open the same way, so what was written in it is in
  Drafts.
- **Drafts in your service's Drafts:** a draft is kept on this laptop at once and in the account's
  Drafts a few seconds after you stop typing, so the phone has it, and one started on the phone turns
  up here to carry on with. Sending or throwing it away takes it off there too, and throwing one away
  has Undo. Offline it waits and
  catches up. Changed in both places, both are kept. See [docs/design.md](docs/design.md#drafts-on-the-server).
- **Shared with the phone:** Settings, Phone signs in to xrnmail-sync on a home server, with the sync
  password or a device login made for the laptop. Settings both devices follow (batches, the Summary,
  straight-through, blocked and muted senders, mail rules, signatures, templates, names and aliases,
  account and folder nicknames, New senders and who was accepted, Always Bcc myself, swipes and
  the rest), each thread's snooze, reminder and pin, and the day's Deliver now go both ways: while
  the window is up a change on the phone shows at once, and from the tray within three minutes.
  Mail itself never goes there. See [docs/design.md](docs/design.md#shared-with-the-phone).
- **Sign in again:** after a password or app password changes, Settings, Accounts takes the new one
  in place of the old, and keeps the account's mail, drafts and settings. A password the server has
  refused isn't tried again until then, so the account's service never sees a wrong login a minute.
  When Gmail wants a sign-in on its website first (after one it found unusual), the account says
  "Sign in to Gmail on the web.", waits 15 minutes between tries, and carries on by itself once
  that's done.
- **Undo send and send later:** a message waits 10 seconds by default before it leaves.
- **Send & Archive:** beside Send in a reply or forward to a thread in the inbox, it sends as Send
  does and archives the thread as it goes; Undo of the send brings the thread back too. No set of
  keys has one, as none of their apps does, but Settings, Shortcuts can give it a key held with Ctrl
  or Alt.
- **Sorting mail:** archive, delete, spam, flag, labels or folders, read and unread, all kept in step
  with the server, one thread or many at once, with Undo (for 5 seconds, or up to 30 as Settings,
  General say: what takes mail away, and anything else offered with Undo, waits that long here before
  the server hears of it). It keeps
  working offline and catches up. On Gmail, Move to (beside Labels, or dragging onto a label) puts the
  label on and takes the thread out of the inbox, as Gmail and Edison do; Labels only labels. On Gmail, threads it thinks matter carry its importance marker, and
  can be marked important or not from the ⋮ over a thread or under a selection. Once the open thread
  is archived or deleted, the next one opens, or the one before, or the list comes back, as Settings,
  General say. Marking it unread closes it, so nothing else gets read.
- **Reading:** a thread is read as it opens, or after a few seconds open, or only when you mark it
  read (Settings, General), so going down the list to look reads nothing by the way. In Unread the
  open thread keeps its place while it's read, so `j` goes on to the one below. A thread reads oldest
  first, or newest first if Settings, General say so: then the newest is on top, open, with the
  middle folded below it over the first, and Reply at the foot and `r` still answer the newest.
- **Trash and Spam:** read them, restore from them, or delete for good.
- **Pinned:** pin a thread from its menu, a row's menu, or by dropping it on Pinned, and find it
  there afterwards. A pin is xrnmail's own note, shared with the phone: the mail service isn't told,
  and flags stay free for what they mean there.
- **Muted threads:** mute a uni group thread or a reply-all storm from its menu, a row's menu or `m`
  (as in Gmail). It leaves the inbox, and what lands in it from then on goes straight to the archive,
  unannounced, until it's unmuted; `is:muted` finds it. Shared with the phone, like a pin.
- **Recently Seen:** the threads you've opened, the last one first, wherever they are now: archived
  ones stay, and what's in Trash or Spam waits there. It keeps the last hundred, on this laptop only,
  and its right-click menu clears it. Reading from the list itself leaves its order as it is.
- **Focused and Other:** a switch in Settings, General, off at first (a profile that saved it on
  keeps it on). On, each account's inbox has people on one side and everything sent to everyone on
  the other, and a sender put on a side stays there. Off, every inbox is one list, and nothing in the
  app mentions the two sides. All Inboxes is every account's inbox whole either way, and its count is
  all of it.
- **Assistant:** packages with their tracking, travel, bills and receipts, and events, found in your
  mail on this laptop. Calendar invitations can be answered from the message, until they're over.
- **Subscriptions:** everyone mailing you in bulk, with how much of each one's mail gets read, and
  Unsubscribe, Add to Summary and Delete all next to each. Sorted by who sends most, by how much is
  read, or by name, and for one account or all. Pick several to put them into the Summary at once
  (or take them out), and open a sender for their page: how much they send, how much came in the
  last week, how much is read, what to do about them, and their mail. The ones left behind and the
  ones in the Summary have sides of their own.
- **The Subscription Summary:** chosen senders' new mail waits, and lands together, daily or weekly at
  the time you pick (the first sender added asks; Settings, Summary changes it or turns it off).
  Senders go in from Subscriptions or a message's menu. When it lands, one notice says so, and the top
  of the inbox has one entry for it until it's read. Its mail is under Summary in the sidebar, each
  Summary under its own heading with Delete all, and stays out of the inbox and its counts.
- **Sender warnings:** forged mail, mail your service couldn't tie to its sender, mail that says it's
  from you and isn't, lookalike addresses, a name showing a different address, a name with hidden
  characters that turn it around, replies going somewhere else. Only your own service's checks count,
  not ones a sender wrote in. It warns; it never vouches.
- **Message details:** "To: me ⌄" over a message opens everything about it, with what Gmail's
  details add: From, Reply-To, To, Cc and Bcc (on your own copies), the full date and the one the
  sender wrote if it's far off, the account and where it is, the address it was
  delivered to, mailed by and signed by, TLS, the SPF, DKIM and DMARC results the receiving server
  wrote down, the mailing list with Unsubscribe, whether you've written to the sender, and the
  warnings. Every address can be selected, copied, written to, searched for, muted, let straight
  through or blocked from there. Escape or a click elsewhere closes it.
- **View original:** a message's ⋮ shows it as your mail service has it, headers and every part, as
  plain text (the first 2 MB of it), with Save as .eml for the whole. It's fetched when asked for,
  since only what's read from a message is kept here.
- **Snooze:** a thread comes back when you say, or when someone replies. Later today, This evening,
  Tomorrow, the weekend and Next week mean what Settings, General say (3 hours on, 18:00, and 9:00 on
  the next day, Saturday and Monday to start with), for snoozing and sending later alike. Later
  today is offered only while it's still today, and This evening only before it comes. Snoozed shows
  when each thread comes back, and Unsnooze, over the thread, on its row or under a selection, brings
  it back now. Snoozing a thread from Archive, or one a search found under Older, puts it back in the
  inbox, to come back to. Archiving, deleting, moving or marking as spam a snoozed thread ends its
  snooze, and Undo brings the snooze back with the thread.
- **Remind me:** on any thread, from its ⋮ or its row's right-click menu, with snooze's times: it
  comes back to the top of the inbox at that time, unread and with a notice, unless someone else
  writes in it first. Remove reminder takes it off. The same reminder as the phone's Remind me, and
  shared with it.
- **Remind if no reply:** beside Send, or on a message you sent from its ⋮, with snooze's times. If
  nobody else has written in the thread by then, it comes back to the top of the inbox, unread, with
  a bell on its row, and the notice says so; a reply from anyone else calls it off, and one of your
  own doesn't. Reminders lists what's waiting and when, and the thread shows it over its subject,
  with Cancel reminder. It's xrnmail's own, as snoozes are, and shared with the phone: your mail
  service isn't told, and archiving a thread that's in the inbox only because of a reminder changes
  nothing there. Archiving or deleting the thread ends the reminder, and Undo brings it back.
- **Clearing out:** one-click unsubscribe, and blocking a sender or a whole @domain: Block @domain is
  in each address's menu in a message's details, beside Block sender (never for your own domain).
- **New senders:** Settings, New Senders holds new inbox mail from anyone an account has never had
  to do with out of the inbox, unannounced, under New Senders in the sidebar with how many wait.
  Accept lets the sender in, with what waits from them; Block blocks them and sends it to Trash, with
  Undo. Someone is known when mail from them reached the account, it wrote to them, a reply comes in a
  thread already here, or the settings name them (accepted, straight through, the Summary, muted).
  Nothing changes on the server: search, All Mail and labels still find held mail. Off to start
  with, and shared with the phone, so the same senders wait on both.
- **Nicknames:** right-click an account or a folder in the sidebar and Rename it, or set an account's
  in Settings, Accounts. The nickname shows in the sidebar and the title over the list; the server's
  name stays as it is. Shared with the phone.
- **Always Bcc myself:** Settings, General, Sending: every message goes to its own From address in
  Bcc too, unless that's already a recipient. Shared with the phone.
- **Muted senders:** their mail arrives as usual and nothing announces it. From a message's menu, or
  Settings, Notifications.
- **Mail rules:** Settings, Rules. A rule looks at From, To or Cc, the subject, the body, the List-Id
  or the attachments (contains, doesn't contain, is, starts with, ends with, or matches a pattern),
  all of them or any, on one account or all, and then labels the message or moves it to a folder,
  archives it, marks it read, flags it, deletes it, marks it important (Gmail), adds it to the
  Summary, lets it straight through, mutes its notice, or stops the rules after it. Rules run in
  their order on each new message in the inbox as it's stored, mail that came while the app was
  closed too, before its batch, the Summary or a notice decide anything, and each message only once.
  What they change reaches the server as anything done by hand does. Apply now runs one over the
  inbox kept here, with Undo. Rule from this… in a message's ⋮ starts one filled in from it: its
  sender, its List-Id and its subject, to change before it's saved. They don't forward: a rule forwarding to a mistyped address would send
  mail to a stranger without anyone seeing it go. See [docs/design.md](docs/design.md#mail-rules).
- **Tracker blocking:** invisible images and known open-trackers are removed, even after Show images:
  in pictures, CSS backgrounds and table cells, pictures a rule loads only under the pointer, and
  pictures that wait to be scrolled to. A picture sized to nothing by a style sheet's class still
  gets through, unless it's from a known tracking service, which is never fetched at all.
- **Attachments:** kept on the laptop with their mail (1 GB at most, the oldest mail's going first), so
  one opens at once and with no network. One still on its way shows how much of it has come, on its
  card and on the page it opens on. A PDF, a picture (PNG, JPEG, GIF, WebP, BMP), a Word document
  (`.docx`), an Excel workbook (`.xlsx`), a table (`.csv`, `.tsv`) or text opens over the mail, with
  Open in a window, Open in another app and Save on its bar; it reaches nothing on the network, and
  Esc closes it. Save all, where a message has several, puts them in one folder, writing over nothing
  that's there. PowerPoint and the older `.doc` and `.xls` aren't drawn. Any other file opens
  in the system's app only when its name and its own bytes agree it's a document, picture, sound,
  film or archive, so a program dressed up as `invoice.pdf` is saved, never opened.
  A row in the list shows its thread's files as small cards, unless Appearance says not to, and one
  opens from there, its message neither opened nor read.
- **Windows of their own:** the last button over a thread opens it in its own window, and the
  composer's does the same for what you're writing. A thread's window follows it into Trash and back,
  and what's typed in a composer is kept when its window is closed.
- **Search:** finds Vietnamese without its marks, so `lich thi` finds "Lịch thi", and reads a search
  as Gmail does: `"quoted phrases"`, `OR`, `-word` or `NOT word`, `from:`, `to:`, `subject:`,
  `filename:`, `in:` or `label:` (`label:"Family trips"`, `in:inbox`, `in:sent`, `in:archive`),
  `is:unread`, `is:read`, `is:flagged`, `is:important`, `is:snoozed`, `is:pinned`, `is:muted`, `has:attachment`,
  `after:` and `before:` (`2026/11/01` or `2026-11-01`), `newer_than:` and `older_than:` (`7d`, `2w`,
  `3m`, `1y`), and `larger:` and `smaller:` (`5M`, `200K`), twelve terms at most. The last word typed
  is offered the operators it could be the start of. What's kept here shows at once; a moment later each account's server is asked about older mail
  too, and what it finds is listed below, under Older. Gmail is asked in its own search language over
  All Mail, any other service with IMAP SEARCH in each folder but Trash and Junk, the newest 200 from
  each. Opening one fetches its whole thread, which then reads, replies and moves like any other, and
  stays on this laptop until it's gone a week unopened. Offline, the search is what's kept here, and
  the list says "Older mail not searched" with the account, and Try again. The empty box offers the last eight searches (finished with Enter, or a result opened from them),
  picked with the arrow keys and Enter, and each can be removed, or all with Clear. They're kept on
  this laptop. The bookmark in the box keeps a search in the sidebar under a name of its own
  (`from:canvas newer_than:7d` as Canvas this week), with its unread count, arranged in Edit Menu with
  the folders, and changed or deleted from its right-click menu. Saved searches stay on this laptop.
- **.eml files:** `xrnmail some.eml`, or Open With from a file manager, shows the message read-only in
  a window of its own, cleaned and with its pictures blocked as mail is. Nobody received it here, so
  it's always unverified, whatever lines it carries saying it was checked. Its files can be saved,
  or opened as an attachment is, and Reply and Forward start from the account it was sent to, or the
  first, once there's one.
- **Find in message:** words in the open thread, in every message and in the HTML ones' own pages,
  without case or marks as search has it, with "2/7" for which match of how many. A message folded
  shut opens if it has them. It's Ctrl+G (Ctrl+Shift+F in the Gmail and Inbox sets), or Find in message
  in the thread's ⋮ More; Enter or F3 goes to the next, Shift with either to the one before, and Esc
  closes it.
- **Faces:** a sender's photo, or their company's logo where their mail passed DMARC, and coloured
  initials otherwise. Your own accounts show your photo in the sidebar and Settings, from Gravatar or
  one you choose there. Settings, General, Show faces turns the lookups off. Who is asked about whom,
  and when, is under [Faces, and what they tell whom](#faces-and-what-they-tell-whom).
- **Safe with hostile mail:** no scripts, and no remote pictures until you ask: Show images for one
  message, Always from this sender, or always for everyone (Settings, General). A sender trusted that
  way gets their pictures by themselves only on mail the receiving server's checks (DMARC, or a DKIM
  signature from their domain) say is theirs; anything else with their address on it asks again.
  A picture shown is fetched with Chrome's own user agent, never one naming the app. One whose
  address is on this laptop, the network it's on or the tailnet isn't fetched, nor one whose name
  leads there: pictures go through the app's own proxy, which looks a name up once and connects to
  the very address it checked, so a name that answers differently a moment later gets nowhere.
  A picture that can't be fetched is a plain block, with a count and Try again. A link that shows one
  address and goes to another asks before it opens, and the right-click menu names the place. See
  [docs/design.md](docs/design.md#hostile-mail).
- **Quoted text folded away:** a reply shows what's new, with `•••` for what it quotes, and previews
  in the list do the same.
- **Wide mail fits the pane:** a newsletter made for a set width, 600 pixels say, is drawn smaller to
  fit a narrower reading pane, pictures and all, and at its own size again once there's room; never
  larger than sent. Mail that flows to any width keeps its size, and a table in it too wide for the
  pane scrolls sideways by itself, so the words round it stay readable.
- **Comfortable to live in:** four quick actions on a row under the pointer and a short and a long swipe
  each way (all of them yours to choose in Settings, Customize Actions), a bar of actions under a
  selection (its ⋮ labels or files every thread picked, pins them, marks them important on Gmail,
  and with the inbox split moves them to Other or Focused), drag to the sidebar, right-click menus (on the sidebar: mark all as read, and Edit Menu to
  choose which of its entries show and in what order, each account's own labels or folders among them,
  with New Label or New Folder to make one on the server), recipient chips, the message beside the
  list or under it (each split dragged to the size you like, and kept) or one thing at a time, one to
  four lines of preview, and Settings you can search.
- **Stays with you:** new mail is announced as it lands, and clicking the notice for a message opens it
  in the inbox. A notice for one message has Archive and Mark read on it too, where the desktop's
  notification server shows buttons, and they work with the window closed. Settings, Notifications,
  Sound adds a soft two-note chime to each notice (off to start with), which keeps quiet while the
  desktop's notifications are silenced (Omarchy's, mako, dunst or SwayNC). Shared with the phone,
  new mail makes no sound here while you're on the phone and not at the laptop, and the other way
  round (Settings, Notifications, Quiet while on the other device). Quiet hours (Settings,
  Notifications) make notices come without a sound in the hours chosen, every day or on weekday
  nights; they're this laptop's own, not the phone's. With Focused and Other,
  mail in Other can arrive unannounced (Settings, Notifications). A thread back from a snooze or a
  reminder is named on its notice as a new message is. Since 1.2.1 one is told of only while it
  waits in the inbox, not after a reply brought it back early, not on an account whose
  notifications are off, and not when its time passed more than five minutes before (the laptop
  asleep or off): then it's back on top of the inbox quietly. Mail brought back from Trash or Spam,
  here or anywhere else, isn't told of as new.
  The tray shows what's unread, closing the window keeps it running there, and it can start at login
  (both in Settings, General). Spell check knows your language, plus English and Vietnamese.
- **Light or dark**, or whatever the system says. In the dark, mail made for a white page is darkened
  to match: light backgrounds go dark and dark text light, each keeping its colour, while pictures,
  anything drawn on a picture, and mail that's dark already stay as sent. Each message has Show
  original colours, and Settings, Appearance can turn it off.
- **xrnhub:** optional (Settings, xrnhub). The hub is told how much is waiting, when the next batch
  is, and when one lands, as counts and times over https, and nothing about the mail itself.

## Pictures

All of these are the app on a throwaway profile against the tests' fake Gmail, with made-up people
and mail.

<table>
<tr>
<td width="50%"><img src="docs/screenshots/all-inboxes.png" alt="All Inboxes with two accounts"><br>
<em>Two accounts in All Inboxes, each with its colour bar, the Summary that landed on top, and a
forged sender's warning.</em></td>
<td width="50%"><img src="docs/screenshots/compose.png" alt="Replying in the composer"><br>
<em>A reply: recipients, the address it goes from, the signature and the quote on show before
it's sent.</em></td>
</tr>
<tr>
<td><img src="docs/screenshots/details.png" alt="A message's details"><br>
<em>"To: me ⌄" opens a message's details: who, where it was delivered, TLS, and SPF, DKIM and DMARC
as the receiving server wrote them.</em></td>
<td><img src="docs/screenshots/dark.png" alt="Dark mode with a darkened newsletter"><br>
<em>Dark, with a newsletter made for a white page darkened to match, and Show original colours.</em></td>
</tr>
<tr>
<td><img src="docs/screenshots/subscriptions.png" alt="Subscriptions"><br>
<em>Subscriptions: each bulk sender, how much of their mail is read, and Unsubscribe, Add to Summary
and Delete all.</em></td>
<td><img src="docs/screenshots/summary.png" alt="A Subscription Summary that has landed"><br>
<em>A Summary that has landed: chosen senders' mail together, once a day.</em></td>
</tr>
<tr>
<td><img src="docs/screenshots/settings-batches.png" alt="Settings, Batches"><br>
<em>Settings, Batches: as it arrives or in batches, the delivery times, who comes straight through,
and how many early deliveries a day.</em></td>
<td><img src="docs/screenshots/assistant.png" alt="The Assistant's Packages list"><br>
<em>The Assistant found a parcel and its tracking number, on this laptop.</em></td>
</tr>
<tr>
<td><img src="docs/screenshots/welcome.png" alt="Adding the first account"><br>
<em>Adding the first account.</em></td>
<td></td>
</tr>
</table>

## Using it

Enter your address and xrnmail works out the service, from the address or the domain's public mail
records. Reading and sending are both checked before anything is kept, and passwords go in your system
keyring: the Secret Service (GNOME Keyring or KeePassXC) anywhere but KDE, which has KWallet. On
Hyprland, Sway and other desktops Electron doesn't recognise it asks for the Secret Service itself.
With no keyring at all, adding an account is refused rather than keeping the password with a key
every copy of Chromium shares.

- **Gmail, Yahoo, iCloud, AOL, Fastmail, Zoho:** an app password from the service. The button in the form
  goes to the right page.
- **Outlook and Microsoft 365:** Microsoft doesn't accept passwords any more, and only lets a registered
  app sign in. Registering one is free and takes a few minutes in
  [Microsoft Entra](https://entra.microsoft.com): allow personal and work accounts, turn on public client
  flows, add the delegated permissions `IMAP.AccessAsUser.All` and `SMTP.Send`, and paste its Application
  ID into xrnmail. You then sign in on Microsoft's own page with a code.
- **Anything else:** your password and the server's details. Only encrypted connections are accepted.

Press `?` for the keys. The first set is the reference app's (Settings, Shortcuts names it), with
Command read as Ctrl: `c` or `d` writes, `r` or Ctrl+R replies, Backspace takes a thread out of view
(archives it), Shift+Backspace deletes, Ctrl+S flags, Shift+I marks read. The keys xrnmail had before still work beside them (`j` and `k` move, `e`
archives, `#` deletes, `m` mutes the thread, `z` undoes). Settings, Shortcuts has the other sets that app offers: Gmail's
(xrnmail's old keys alone, where Delete deletes), Apple Mail's, Outlook's and Inbox's, each from its
maker's list with Command read as Ctrl. Any action's key can be changed there: press Change, then the
new key. A key another action has is offered to take over, and a change can go back to the set's own.
Ctrl+N, Ctrl+F, Ctrl+Enter and F5 are the menu's and the composer's in every set. Ctrl+F being Search in
all of them, finding in a message is Ctrl+G, which Apple Mail and Outlook use for the next match, where
the set's Ctrl+Shift+F is taken, and Ctrl+Shift+F in Gmail's and Inbox's, where it's free.
Send & Archive has no key in any set; one given to it has to be held with Ctrl or Alt, since it's
pressed while writing.

To have mail links open here, press Use for mail links in Settings, General after installing, which
runs `xdg-mime default xrnmail.desktop x-scheme-handler/mailto`; once they do, it says Default. A
browser may keep its own choice for mail links (in Firefox and Zen: Settings, Applications, mailto).

Another app can open a thread with `xrnmail://thread/<account>/<thread>`, or fill in the search box with
`xrnmail://search?q=<words>`; xrnhub's search does. Such a link only ever shows something
([design notes](docs/design.md#links-from-outside)).

## Live mail

With Settings, Batches set to **As it arrives**, mail is live: there's no button to press and nothing
to wait for.

- **How:** each account keeps one connection open on its inbox, read-only, in IMAP IDLE
  ([RFC 2177](https://www.rfc-editor.org/rfc/rfc2177)). The server speaks up the moment a message
  lands there, leaves it (archived or deleted on your phone or the web), or is read or flagged
  elsewhere. Within a second xrnmail runs its ordinary sync for that account, so what you see is
  what the server has. A burst of changes, like a phone marking thirty messages read, is one sync.
- **The rest of the account** (Sent, labels, folders) is read every three minutes, on waking from
  sleep, when the network changes (a VPN reconnecting, another Wi-Fi), and when the window comes
  back after a minute away. In the tray that's every 15 minutes for an account whose inbox is being
  watched. The connection is still asked every three whether it's alive, and an account whose
  connection isn't, or whose service has no IDLE, is read every three. A watch that drops is opened
  again after 2 seconds, then 10, 30 and every minute, and syncs once it's back.
- **A server gone quiet** is given up on rather than waited for: 30 seconds to connect, 20 to be
  greeted, and a minute with a command out and nothing heard. The status line says it couldn't reach
  the service, and it tries again after 5 seconds, then 15, 30 and 60, and from then on with the
  three-minute passes; waking from sleep starts that over. A change that was on its way then waits
  and goes again; it isn't counted as refused.
- **Why not Gmail's own push:** Gmail's [push notifications](https://developers.google.com/workspace/gmail/api/guides/push)
  go through Google Cloud Pub/Sub and the Gmail API, which need an OAuth sign-in and a Google Cloud
  project of your own. xrnmail signs in to Gmail with an app password over IMAP, and IMAP has IDLE,
  which Gmail supports. Outlook's push
  ([Microsoft Graph change notifications](https://learn.microsoft.com/en-us/graph/change-notifications-overview))
  needs a public web address for Microsoft to call, and Graph permissions beyond the IMAP and SMTP
  ones xrnmail asks for, so Outlook is watched over IMAP IDLE too.
- **In batches** mail is watched the same way, and then waits for its time. The Subscription Summary
  waits for its own time either way.

## Faces, and what they tell whom

Finding a picture for someone means asking somebody else, so this is all that's asked, and of whom:

- **Gravatar** (gravatar.com, run by Automattic), for each sender and for your own accounts: the
  SHA-256 hash of the address, never the address itself, asking for a 96-pixel photo. Gravatar sees
  your IP address and when you asked, and can tell whose hash it is for an address it already knows.
- **DNS**, through your usual resolver, for a sender with no Gravatar on a company's domain, whose
  newest mail here passed DMARC by your service's checks: the TXT
  record `default._bimi.<domain>`, then the same for the company domain above it
  (`e.shop.example`, then `shop.example`). That's where a company publishes its
  [BIMI](https://bimigroup.org/) logo.
- **Whoever hosts that logo**, named in the record, so the sender's domain chooses who: often the
  company itself or a certificate authority such as DigiCert or Entrust. One fetch of the SVG.
- **DuckDuckGo's icon service** (`icons.duckduckgo.com`, no account or key; Clearbit's free logo
  service closed in December 2025), for a company with no BIMI logo: the domain name, for its site's
  icon. Free mail domains (gmail.com, outlook.com, yahoo.com and the like) never get a logo, so a
  friend on Gmail doesn't get Gmail's, and nor do your own addresses.

When: when someone is first named in a list (a row of the inbox, search, Subscriptions and the
rest). Never as their mail arrives, which would tell them it had, and so mail waiting for its batch
asks nothing until it's there; and never when a message is opened, so nobody learns when you read
anything. With Show faces off (Settings, General) nothing is asked at all, and everyone has their
initials, apart from a photo you chose for your own account. A face found is kept for 30 days in the profile's `faces` folder, "none" for 7,
and a lookup that failed is tried again after 6 hours, so each person and company is asked about
rarely. Every request is https to a public name (never one that resolves to this laptop or its local
network, so a logo record can't point at your router), with no cookies or redirects, 8 seconds and 200 KB
at most (64 KB for SVG), and what comes back has to be a picture by its own bytes. PNG and JPEG are
drawn again, smaller, by Chromium's decoder in the main process, so nothing but pixels is kept;
an SVG is only ever shown as an `<img>`, where it can neither run nor fetch anything. Pictures in
messages are as before: blocked until you ask.

A face proves nothing: anyone can publish one for their own address or domain. Mail with a sender
warning shows initials, whatever pictures there are, and a company's logo or icon shows only for a
sender whose mail passed DMARC, so a stranger writing a company's address, or a domain with no
checks of its own, doesn't get the company's face.

Your own accounts: Google has no way to get a Google account's profile photo without signing in
with OAuth. The People API needs it, and the old Picasa address that answered by email was shut down
in 2019. These accounts sign in with app passwords, so your photo is your Gravatar, or one you choose
in Settings, Accounts, which stays on this laptop and is sent nowhere.

## Where it differs from Edison Mail

xrnmail looks and works like Edison Mail for Mac, in its own code and with none of its artwork: the
same window, the same rows and quick actions, the same sections in Settings and the same keys. Edison
has withdrawn its desktop app, so the reference is the pictures in its Mac help pages, from late
2023.

Kept from xrnmail, where Edison has nothing: batches and straight-through senders (As it arrives,
which is how Edison always works, is one switch away), the delivery line
over the list, Snoozed, Reminders and Attachments in the sidebar, search without Vietnamese marks, sender
warnings, xrnhub, and the one-thing-at-a-time layout. An account can be kept out of All Inboxes
(Settings › Accounts): it still syncs and keeps its own inbox, folders and count, but All Inboxes,
Unread, Today and the unread figures leave it out, on the phone too. Each account's notifications
are switched in the same place. From the phone app: New senders, nicknames for accounts and
folders, Always Bcc myself, quiet hours, and Remind me on any thread, not only after a message you
sent. The sidebar's labels and folders show how many threads in each are unread, and the inboxes'
figures are pills, as in the phone's drawer.

Not here, though Edison has them:

- Settings' Labels, Back up & Sync and Privacy pages, which Edison's pictures name but don't open.
  Back up & Sync would need a server of Edison's.
- From Appearance: the Scaling slider (View's zoom does that here).
- From General: which of Cc and Bcc a new message shows; replies opening in a window of their own;
  and a count beside Unread, which here is the inbox's unread and would only
  repeat the inbox's count. Today has its count, of what came today and is unread.
- A message's own ⋮ has Reply all, Forward, View original and Rule from this… here (and Send again on a message you sent). Edison's also has Pin Thread, Trash, Mark as
  Unread, Add sender to Summary, Mute notifications and Move to Other, which here are over the thread,
  under ⋮ More, or in "To: me ⌄" (Move to Other only while the inbox is split). The ⋮ on the bar
  under a selection has Labels or Move to, Mark as important or not important (on Gmail), Pin, and
  with the inbox split Move to Other here.

Done differently:

- Settings and the sync status sit at the foot of the sidebar, because Linux hides the menu bar
  Edison keeps its Preferences in. Appearance has an Edit Menu button beside the right-click one.
- A pinned thread stays where it is in its list and is gathered under Pinned. Whether Edison also
  lifts pinned mail to the top of a list isn't shown anywhere, so it isn't done.
- The composer starts as a panel in the window and moves to a window of its own when asked; Edison's
  is always a window.
- A thread's own window stays open when the thread is archived or deleted, showing it where it went
  with Undo still there, and closes when it's marked unread or gone for good.
- Block Domain is Block @domain in an address's menu in the details here, beside Block sender, and
  never offered for a domain one of your own addresses is at.
- New senders is closest to the screener other mail apps have: held mail stays in your service's
  inbox, and only xrnmail, here and on the phone, keeps it apart. Accepting or blocking is per sender,
  with Accept all over the list.
- Muted senders are a list of addresses or @domains typed in or added from a message, as blocked
  senders are; Edison picks them from contacts.
- How the Summary and batches sit together is xrnmail's, since Edison has no batches. A sender in the
  Summary waits for its time, not the next batch, and does with batches off; Deliver now is for the
  batch and leaves it waiting. Letting a sender straight through takes them out of it, and adding one
  to it takes them off that list; an address in one beats its @domain in the other. Its mail stays
  in your service's inbox: only xrnmail, here and on the phone, shows it apart.
- The Inbox set is from Inbox's own Shift+? list, as people who used it wrote it down, since Google's
  help page only ever said to press Shift+?. Apple's page leaves out deleting, flagging and searching,
  so those are from Mail's menus. Outlook's is Outlook for Mac's.
- In Edit Menu a label moves among the ones beside it, taking what's inside it along, and hiding one
  hides what's inside it. An account's All Mail, Sent and the rest stay where they are. Making a label
  or folder goes to the server there and then, so it needs a connection, where other changes wait.
- A changed key is one key for its action, in place of all the set's keys for it.
- Edison's Focused Inbox is one switch for everything, and in its pictures All Inboxes is split too,
  with All Other beside it. Here the switch (Settings, General) is the same one, off until you turn
  it on, and it splits only each account's own inbox: All Inboxes shows every account's mail
  together, Other included.
- Edison finds faces on servers of its own. Here they come from Gravatar, BIMI and DuckDuckGo's icons,
  asked from this laptop, and a sender with a warning keeps their initials.
- A draft from your service's Drafts, written on the phone say, brings its words in as plain text and
  what it quotes as it was quoted, since its HTML is the service's and can carry a stranger's. A draft
  changed on two devices before either heard of the other is kept twice, so neither's words are lost.
  Edison doesn't say what it does then.
- A sender's figures are counted from the mail kept on this laptop (90 days by default), and "read"
  is read anywhere, by what your mail service says, since nothing here can know what was opened.
  Edison works out its open rate on its own servers. Picking several is by the tick box beside each,
  or with Ctrl or Shift, where Edison's phone app holds a finger down.
- Recently Seen is a reading of its name. Edison's sidebar has it, after All Sent, in every picture,
  and nothing it publishes says what it lists. Here it's a history of the threads opened.
- Of General's choices, Edison's pictures show only the one each is set to. "When mail is Archived or
  Deleted" shows Open next; Open the one before and Go back to the list are xrnmail's. "Mark as read
  after" shows Instantly; here there are 1, 2 and 5 seconds, and only when marked. "Default reply
  behavior" shows Reply All, with the button beside each message drawn as Reply All; here that's
  what it decides, and the foot of a thread keeps both buttons and the keys keep their own.
- How long Undo lasts after archiving, deleting and moving is 5, 10, 20 or 30 seconds (Settings,
  General; Edison's pictures show 5). Show only one undo isn't a choice here, because it's how Undo
  always is: each new one takes the place of the one before, and `z` undoes the one showing.
- Edison's help says notices can be for Focused alone; here that's Only mail in Focused, under
  Notifications, while the inbox is split. Its badge setting to match isn't here: the tray counts
  everything unread.
- Edison's layouts are Reading Pane Right, Reading Pane Bottom and Full Screen; here they're Layout's
  side by side, Message under the list, and One thing at a time (Settings, General).
- View original is a sheet over the window, where Edison's is a window of its own, and Save as .eml
  is its Download.
- Edison's Adaptive Coloring is Darken mail made for a white page here (Settings, Appearance), with
  Show original colours on each message darkened. How Edison darkens isn't published; here the
  colours are moved one by one, never the pictures.
- On the bar under a selection, Labels adds a label to every thread picked (taking one off is a
  thread at a time), and labels and folders need the threads to be from one account. Move to Other
  and Move to Focused keep each picked thread's sender on that side, since that's how Focused and
  Other are decided here.
- Gmail's importance markers are a small grey tag after a row's subject, which Settings, Appearance
  can hide, and only Gmail threads have them. Mark as important and Mark as not important are on the ⋮
  over a thread and the ⋮ on the bar under a selection, not on a message's own ⋮, because Gmail marks
  a whole conversation. Like a flag, the mark itself shows it's done: there's no toast with Undo.
- Recent searches are as Edison's phone app has them (https://9to5mac.com/?p=837422); its Mac app's
  pictures show only the box.
- Snooze isn't in the Mac app's pictures, and reviews say it had none; Edison's phone app snoozes to
  Later today at 18:00, Tomorrow at 9:00 and Next week on Monday at 9:00, each changeable. Here Later
  today is some hours on (3 to start with) and This evening is its own choice, and each time can be
  changed in Settings, General. On a Saturday or Sunday the weekend to come is next weekend's.

## What it doesn't do yet

- It's used every day with Gmail. Outlook, Yahoo, iCloud and the rest have been tried only against
  the tests' fake servers, so expect surprises from real ones, Outlook's sign-in most of all.
- No translation, or written summaries of what mail says, and nothing is built for Windows or
  macOS. The phone has an app of its own, xrnmail-android, which isn't public yet.
- The Assistant reads machine-readable facts first, then strict patterns in English and Vietnamese. It
  will miss things: a wrong entry is worse than a missing one.
- Older mail (past the 90 days, or up to three years, that Settings keep, unless they keep
  Everything) is found only by searching:
  it isn't listed, and doesn't count, anywhere else but Pinned and Recently Seen once it's been opened.
- A scheduled message goes out when the app is running at or after its time. Closing the window keeps
  it running; Quit doesn't, though anything only waiting out Undo goes before it closes.
- Draft sync has been checked on a real Gmail account between two copies of xrnmail, not yet with
  drafts written in Gmail's own apps.

## How it's put together

```
src/main/       the main process: IMAP sync and watching (source.ts, sync.ts), changes (writer.ts),
                sending (sender.ts), the store (store.ts, SQLite), batches, the Assistant, faces,
                and service.ts, which holds everything the app does with the clock and network passed in
src/preload/    the bridge: the page reaches the main process only through window.mail
src/renderer/   the page (React): sidebar, list, reader, composer, settings
src/shared/     what both sides use: types, keys, sidebar order, quoting, darkening, snooze times
tests/          unit tests (Vitest), with a fake Gmail (IMAP) and SMTP server
e2e/            UI tests (Playwright) that drive the built app against those fake servers
server/         xrnmail-sync, the small service that keeps settings and snoozes in step with
                xrnmail on a phone and hands the phone app its updates (Python, standard library
                and bcrypt; deploy.sh installs it)
```

`server/xrnmail-sync.py` is for keeping a phone and this laptop in step: the settings both follow,
and each thread's snooze, reminder and pin. It never sees mail, address books or passwords, only
what the person chose, under one login, on a server of the person's own. It also serves the phone
app's releases (`/update/`), which the phone checks for itself. Settings › Phone signs the
laptop in, with the sync password or a device login made for it;
[docs/design.md](docs/design.md#shared-with-the-phone) says what's shared and how two changes meet.

There's no server of xrnmail's own between you and your mail. Each account talks straight to its mail service: IMAP for
reading (opened read-only, so syncing can't change anything), IMAP again for changes, on their own
connection, and SMTP for sending. What you do is applied here at once and queued for the server,
so it works offline and survives a restart. [docs/design.md](docs/design.md) explains each part and
why it's built that way.

The profile is `~/.config/xrnmail`: `mail.sqlite` (the mail kept here, the queue of changes, drafts,
snoozes, pins and settings), `drafts` (files attached to drafts), `faces`, and `sync.log`, a line for
each connection that failed: when, which service (with a short hash, never the address), what it was
doing, how far it got, the error's code, how long it took and the server addresses tried, never what
a server said or anything of the mail. It keeps 256 KB and the 256 KB before. The profile is readable
only by you and isn't encrypted, so full-disk encryption covers it. Passwords aren't there: they're
in the keyring.

## Building and installing

Linux x64, Node 24 (the Node inside Electron 44) and npm.

```sh
npm install
npm run dev                    # run it with live reload
npm run build && npm start     # run the built app
npm run app:install            # build an AppImage and add it to the launcher
```

`npm run app:install` (`scripts/install-linux-app.sh`) builds an AppImage into `dist/`, puts it at
`~/Applications/xrnmail.AppImage`, and adds a launcher (`~/.local/share/applications/xrnmail.desktop`)
that also takes `mailto:` and `xrnmail:` links and `.eml` files, is found by searching for mail, and has New Message
on its right-click menu. Run it again to update: the new file is renamed over the old one, so
a running copy carries on. The launcher and Start at login run the AppImage with
`--appimage-extract-and-run`, from an unpacked copy in `~/.cache/xrnmail`, not from a FUSE mount
that takes the app down with it if the mount goes, and not from `/tmp`, which is memory on many
systems. Each install, and the app itself five minutes after it starts, removes the unpacked copies
of older builds that nothing runs from.

Installed builds turn off Electron's run-as-Node, `NODE_OPTIONS` and inspector switches, quit if
started with a debugging port, and ignore the `XRNMAIL_*` variables the tests use, so nothing else
running as you can drive an app holding your mail passwords or point it at another server.

## Tests

```sh
npm test                           # logic, against fake IMAP and SMTP servers over real sockets,
                                   # and the real xrnmail-sync for sharing (needs python3 with bcrypt)
npm run typecheck
E2E_HEADLESS=1 npm run test:e2e    # builds, then drives the app, including a hostile email
python3 -m unittest server/test_xrnmail_sync.py server/test_deploy.py   # the sync service (needs bcrypt)
```

About 1,050 unit tests and 185 UI tests. The UI tests run the built app on a throwaway profile
against the fake Gmail, with links and file opens recorded rather than opened and no lookups on the
network. `E2E_HEADLESS=1` keeps their windows off the desktop; without it a tiling window manager
makes them too narrow for three panes. CI (`.github/workflows/ci.yml`) runs the type check, the unit
tests and a build, and the UI tests under `xvfb-run`, on every pull request.

`SHOTS=<folder> E2E_HEADLESS=1 npx playwright test shots` takes well over a hundred pictures of the app
with made-up mail, in light and dark, for looking it over.

## Licence

[MIT](LICENSE) © Xernnn.

The app's typeface is MiSans by Xiaomi, used under the MiSans font licence (free for commercial use
when the software notes that it uses MiSans). The font files, in `src/renderer/src/fonts/`, are not
covered by this repository's licence. https://hyperos.mi.com/font/en/

Word documents are drawn by [docx-preview](https://github.com/VolodymyrBaydalka/docxjs) (Apache-2.0),
and Office files unpacked by [JSZip](https://github.com/Stuk/jszip) (MIT).
