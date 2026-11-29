import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ConversationList } from '../../components/whatsapp/ConversationList';
import { ChatWindow } from '../../components/whatsapp/ChatWindow';
import { ContactInfoPanel } from '../../components/whatsapp/ContactInfoPanel';
import { IncomingCallNotification } from '../../components/whatsapp/IncomingCallNotification';
import { WhatsAppConnectionCard } from '../../components/whatsapp/WhatsAppConnectionCard';
import { useRealtime } from '../../hooks/useRealtime';
import { useWhatsAppIntegration } from '../../hooks/useWhatsAppIntegration';
import { useIsMobile } from '../../hooks/useMediaQuery';
import { ENV } from '../../lib/env';
import toast from 'react-hot-toast';
import { useChatStore } from '../../store/chatStore';
import { useContacts, useTags, useContactTags } from '../../lib/dataHooks';
import { cn, formatPhone } from '../../lib/utils';
import { tagDot } from '../../lib/tagColors';
import { useIsTutor } from '../../hooks/useIsTutor';
import { MessageSquare, Loader2, ChevronLeft, ChevronRight, Users, UserCheck, Clock, Plus, GraduationCap } from 'lucide-react';

const MEDIA_PREVIEW = {
  image: '📷 Photo',
  audio: '🎤 Voice message',
  video: '🎥 Video',
  document: '📄 Document',
  sticker: 'Sticker',
  location: '📍 Location',
};


function LabelsSidebar({ collapsed, onToggle }) {
  const tagsQ = useTags();
  const contactTagsQ = useContactTags();
  const contactsQ = useContacts();
  const tagFilter = useChatStore((s) => s.tagFilter);
  const setTagFilter = useChatStore((s) => s.setTagFilter);
  const filter = useChatStore((s) => s.conversationFilter);
  const setFilter = useChatStore((s) => s.setFilter);

  const tags = tagsQ.data ?? [];
  const contacts = contactsQ.data ?? [];
  const contactTags = contactTagsQ.data ?? [];

  const totalCount = contacts.length;

  const tagCounts = useMemo(() => {
    const counts = {};
    for (const tag of tags) {
      const ids = new Set(contactTags.filter((ct) => ct.tag_id === tag.id).map((ct) => ct.contact_id));
      counts[tag.id] = contacts.filter((c) => ids.has(c.id)).length;
    }
    return counts;
  }, [tags, contactTags, contacts]);

  const itemCls = (active) =>
    cn(
      'flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-sm transition-colors',
      active
        ? 'bg-green-50 text-green-700 font-semibold'
        : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900',
    );

  const countBadge = (n, active) =>
    n > 0 ? (
      <span
        className={cn(
          'ml-auto text-xs font-medium tabular-nums',
          active ? 'text-green-600' : 'text-gray-400',
        )}
      >
        {n}
      </span>
    ) : null;

  if (collapsed) {
    return (
      <div className="flex w-10 flex-shrink-0 flex-col items-center border-r border-gray-200 bg-white py-3 gap-1">
        <button
          type="button"
          onClick={onToggle}
          className="rounded-md p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700"
          aria-label="Expand sidebar"
        >
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>
    );
  }

  return (
    <div className="flex w-[220px] flex-shrink-0 flex-col border-r border-gray-200 bg-white">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3.5 border-b border-gray-100">
        <span className="text-sm font-semibold text-gray-800">Inbox</span>
        <button
          type="button"
          onClick={onToggle}
          className="rounded-md p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-600"
          aria-label="Collapse sidebar"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-2 py-2 space-y-0.5">
        {/* ── Fixed filters ── */}
        <button
          type="button"
          className={itemCls(!tagFilter && filter === 'all')}
          onClick={() => { setTagFilter(null); setFilter('all'); }}
        >
          <MessageSquare className="h-4 w-4 shrink-0 opacity-70" />
          <span className="flex-1 truncate">All chats</span>
          {countBadge(totalCount, !tagFilter && filter === 'all')}
        </button>

        <button
          type="button"
          className={itemCls(!tagFilter && filter === 'unread')}
          onClick={() => { setTagFilter(null); setFilter('unread'); }}
        >
          <Users className="h-4 w-4 shrink-0 opacity-70" />
          <span className="flex-1 truncate">Unassigned</span>
        </button>

        <button
          type="button"
          className={itemCls(false)}
          onClick={() => { setTagFilter(null); setFilter('all'); }}
        >
          <UserCheck className="h-4 w-4 shrink-0 opacity-70" />
          <span className="flex-1 truncate">Assigned to me</span>
        </button>

        <button type="button" className={itemCls(false)}>
          <Clock className="h-4 w-4 shrink-0 opacity-70" />
          <span className="flex-1 truncate">Reminders</span>
        </button>

        {/* ── Labels ── */}
        {tags.length > 0 && (
          <>
            <div className="flex items-center justify-between px-2.5 pt-4 pb-1.5">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-gray-400">Labels</span>
              <button
                type="button"
                className="rounded p-0.5 text-gray-400 hover:bg-gray-100 hover:text-gray-600"
                title="Manage labels"
                onClick={() => window.location.href = '/tags'}
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>
            {tags.map((tag) => {
              const active = tagFilter === tag.id;
              return (
                <button
                  key={tag.id}
                  type="button"
                  className={itemCls(active)}
                  onClick={() => { setTagFilter(tag.id); setFilter('all'); }}
                >
                  <span {...tagDot(tag.color, 'h-3.5 w-3.5 shrink-0 rounded-sm')} />
                  <span className="flex-1 truncate">{tag.name}</span>
                  {countBadge(tagCounts[tag.id] ?? 0, active)}
                </button>
              );
            })}
          </>
        )}
      </div>
    </div>
  );
}

/** Tutors: the bar above the inbox says whose chats these are. */
function TutorBar() {
  return (
    <div className="flex h-14 items-center gap-3 border-b border-gray-200 bg-white px-4">
      <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-green-50 text-green-700">
        <GraduationCap className="h-4 w-4" />
      </div>
      <div className="min-w-0">
        <div className="text-sm font-semibold text-gray-900">Enrolled students</div>
        <div className="truncate text-xs text-gray-500">Students with the Enrolled label, from the day they enrolled.</div>
      </div>
    </div>
  );
}

export function WhatsAppPage() {
  const queryClient = useQueryClient();
  const processingMessages = useRef(new Set());
  // Coalesce conversation-list invalidations: a burst of inbound messages should
  // refetch the (1000-row) contact list once, not once per message.
  const contactsInvalidateTimer = useRef(null);
  const selectedWaId = useChatStore((s) => s.selectedWaId);
  const setSelectedWaId = useChatStore((s) => s.setSelectedWaId);
  const wa = useWhatsAppIntegration();
  const isMobile = useIsMobile();
  // Open by default on desktop; closed on mobile (it opens as a full-screen
  // drawer there, so it must not cover the thread on load).
  const [showContactInfo, setShowContactInfo] = useState(() => !isMobile);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  // Tutors: Enrolled students' chats only, no labels, contact panel or calls.
  const isTutor = useIsTutor();

  // /whatsapp?chat=<number> opens that chat, e.g. from a "Reply to <student>"
  // alert sent to the team on WhatsApp.
  useEffect(() => {
    const chat = (new URLSearchParams(window.location.search).get('chat') || '').replace(/\D/g, '');
    setSelectedWaId(chat || null);
  }, [setSelectedWaId]);

  // Mobile: the phone/browser Back button should close the contact panel first
  // (returning to the chat), not jump straight back to the dashboard. Push a
  // history entry while the panel is open and close it on Back.
  useEffect(() => {
    if (!isMobile || !showContactInfo) return undefined;
    window.history.pushState({ waPanel: true }, '');
    const onPop = () => setShowContactInfo(false);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [isMobile, showContactInfo]);

  // Close the panel through history on mobile so the pushed entry is consumed;
  // directly on desktop.
  const closeContactInfo = () => {
    if (isMobile && window.history.state?.waPanel) window.history.back();
    else setShowContactInfo(false);
  };
  const toggleContactInfo = () => {
    if (showContactInfo) closeContactInfo();
    else setShowContactInfo(true);
  };

  useRealtime({
    enabled: !ENV.USE_MOCK && wa.connected,
    onMessage: (payload) => {
      try {
        if (payload.new?.wa_id) {
          const waId = payload.new.wa_id;
          const newMsg = payload.new;
          const msgKey = newMsg.id || `${newMsg.body}_${newMsg.created_at}_${newMsg.direction}_${newMsg.wa_id}`;
          if (processingMessages.current.has(msgKey)) return;
          processingMessages.current.add(msgKey);
          setTimeout(() => {
            processingMessages.current.delete(msgKey);
          }, 1000);

          // WhatsApp-style in-app banner: a new inbound message from a chat you
          // are NOT currently viewing shows a tappable toast. Only while the app
          // is on screen — when it's backgrounded or closed, the push
          // notification covers it instead (so you never get both).
          const openChat = useChatStore.getState().selectedWaId;
          if (
            newMsg.direction === 'inbound' &&
            typeof document !== 'undefined' &&
            document.visibilityState === 'visible' &&
            openChat &&
            waId !== openChat
          ) {
            const contactsData = queryClient.getQueryData(['whatsapp_contacts']);
            const list = Array.isArray(contactsData) ? contactsData : contactsData?.contacts || [];
            const name = list.find((c) => c.wa_id === waId)?.name || formatPhone(waId) || waId;
            const preview =
              newMsg.message_type && newMsg.message_type !== 'text'
                ? MEDIA_PREVIEW[newMsg.message_type] || 'New message'
                : (newMsg.body || '').trim() || 'New message';
            toast(
              (t) => (
                <button
                  type="button"
                  onClick={() => {
                    toast.dismiss(t.id);
                    useChatStore.getState().setSelectedWaId(waId);
                  }}
                  className="flex w-full flex-col items-start gap-0.5 text-left"
                >
                  <span className="text-[13px] font-semibold">{name}</span>
                  <span className="line-clamp-2 text-[12px] opacity-90">{preview}</span>
                </button>
              ),
              { id: `wa-inapp-${waId}`, duration: 4000 },
            );
          }

          queryClient.setQueryData(['whatsapp_messages', waId], (oldData) => {
            if (!oldData) return [newMsg];
            const exists = oldData.some((msg) => {
              if (msg.id && newMsg.id && msg.id === newMsg.id) return true;
              return (
                msg.body === newMsg.body &&
                msg.created_at === newMsg.created_at &&
                msg.direction === newMsg.direction &&
                msg.wa_id === newMsg.wa_id
              );
            });
            if (exists) return oldData;
            // Our own send: the saved row replaces its on-screen placeholder
            // (temp_ id, same text) instead of showing next to it.
            if (newMsg.direction === 'outbound') {
              const tempIdx = oldData.findIndex(
                (m) => String(m.id || '').startsWith('temp_') && m.body === newMsg.body,
              );
              if (tempIdx !== -1) {
                const replaced = [...oldData];
                replaced[tempIdx] = { ...newMsg };
                return replaced;
              }
            }
            const updated = [...oldData, newMsg].sort(
              (a, b) => new Date(a.created_at || 0) - new Date(b.created_at || 0),
            );
            const seenIds = new Set();
            const deduped = updated.filter((msg) => {
              if (msg.id) {
                if (seenIds.has(msg.id)) return false;
                seenIds.add(msg.id);
              }
              return true;
            });
            const seenContent = new Set();
            return deduped.filter((msg) => {
              const key = `${msg.body || '[no body]'}_${msg.created_at}_${msg.direction}_${msg.wa_id}`;
              if (seenContent.has(key)) return false;
              seenContent.add(key);
              return true;
            });
          });
          if (!contactsInvalidateTimer.current) {
            contactsInvalidateTimer.current = setTimeout(() => {
              contactsInvalidateTimer.current = null;
              queryClient.invalidateQueries({ queryKey: ['whatsapp_contacts'] });
            }, 1500);
          }
        }
      } catch (error) {
        console.error('Error processing real-time message:', error);
      }
    },
    onContactUpdate: () => {
      try {
        queryClient.invalidateQueries({ queryKey: ['whatsapp_contacts'] });
      } catch {
        /* a missed refresh is picked up by the next one */
      }
    },
  });

  if (wa.loading && !wa.chooseNumberState) {
    return (
      <div className="-mx-4 -my-4 flex h-[calc(100vh-56px-env(safe-area-inset-top))] items-center justify-center bg-brand-chatBg sm:-mx-6 sm:-my-6 sm:h-[calc(100vh-64px-env(safe-area-inset-top))] lg:-mx-8 lg:-my-8">
        <div className="flex flex-col items-center gap-3">
          <Loader2 className="h-8 w-8 animate-spin text-gray-400" />
          <span className="text-sm text-gray-500">Loading WhatsApp…</span>
        </div>
      </div>
    );
  }

  if (!wa.connected && isTutor) {
    return (
      <div className="-mx-4 -my-4 flex h-[calc(100vh-56px-env(safe-area-inset-top))] items-center justify-center bg-brand-chatBg px-6 text-center sm:-mx-6 sm:-my-6 sm:h-[calc(100vh-64px-env(safe-area-inset-top))] lg:-mx-8 lg:-my-8">
        <div>
          <MessageSquare className="mx-auto h-8 w-8 text-gray-400" />
          <p className="mt-3 text-sm font-medium text-gray-600">WhatsApp isn't available right now</p>
          <p className="mt-1 text-xs text-gray-500">Please ask the Score Smart team to check the WhatsApp connection.</p>
        </div>
      </div>
    );
  }

  if (!wa.connected) {
    return (
      <div className="-mx-4 -my-4 h-[calc(100vh-56px-env(safe-area-inset-top))] sm:-mx-6 sm:-my-6 sm:h-[calc(100vh-64px-env(safe-area-inset-top))] lg:-mx-8 lg:-my-8">
        <div className="flex h-full flex-col sm:flex-row">
          <div className="hidden h-full w-[320px] flex-col border-r border-brand-border bg-white sm:flex">
            <div className="p-4">
              <div className="text-xs font-medium uppercase tracking-wide text-gray-400">Conversations</div>
            </div>
            <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-gray-100">
                <MessageSquare className="h-7 w-7 text-gray-400" />
              </div>
              <p className="mt-3 text-sm font-medium text-gray-500">No conversations</p>
              <p className="mt-1 text-xs text-gray-400">Connect WhatsApp to start</p>
            </div>
          </div>
          <div className="flex flex-1 flex-col items-center justify-center bg-brand-chatBg px-4 sm:px-6">
            {wa.chooseNumberState ? (
              <div className="w-full max-w-2xl rounded-xl border border-border bg-card p-6 shadow-sm space-y-4">
                <h3 className="text-lg font-semibold">Choose a WhatsApp Number</h3>
                <p className="text-sm text-muted-foreground">
                  Multiple numbers were found on your WhatsApp Business Account. Select the one you want to
                  connect to this workspace.
                </p>
                <div className="space-y-3">
                  {/* The right row was sitting somewhere in a list of twenty,
                      indistinguishable from its duplicates. Put it first. */}
                  {[...wa.chooseNumberState.numbers]
                    .sort((a, b) => Number(Boolean(b.recommended)) - Number(Boolean(a.recommended)))
                    .map((num) => (
                    <button
                      key={num.id}
                      onClick={() => wa.selectNumber(num.id)}
                      disabled={wa.loading}
                      className="w-full flex items-center justify-between rounded-lg border border-border p-4 hover:bg-accent transition-colors text-left disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <div className="min-w-0">
                        <p className="font-medium">{num.display_phone}</p>
                        {/* The same number appears once per WhatsApp Business
                            Account, and only one of those is the registered,
                            sendable one -- picking another fails with Meta's
                            opaque "Invalid parameter". With several identically
                            named accounts, the number and name alone do not
                            tell them apart. */}
                        <p className="truncate text-sm text-muted-foreground">
                          {num.verified_name ? `${num.verified_name} · ` : ''}
                          {num.waba_id ? `WABA ${num.waba_id}` : 'WABA unknown'}
                        </p>
                        {/* The id is the only thing that actually tells two
                            copies of the same number apart. */}
                        <p className="truncate font-mono text-xs text-muted-foreground/70">ID {num.id}</p>
                      </div>
                      <div className="flex items-center gap-2">
                        {num.recommended && (
                          <span className="rounded-full bg-emerald-600 px-2 py-0.5 text-xs font-semibold text-white">
                            This one
                          </span>
                        )}
                        {num.quality_rating === 'GREEN' && (
                          <span className="text-xs bg-green-100 text-green-700 px-2 py-0.5 rounded-full">Good quality</span>
                        )}
                        <span
                          className={
                            String(num.status).toUpperCase() === 'CONNECTED'
                              ? 'rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-700'
                              : 'text-xs text-muted-foreground'
                          }
                        >
                          {num.status}
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <WhatsAppConnectionCard wa={wa} />
            )}
          </div>
        </div>
      </div>
    );
  }

  const showList = isMobile ? !selectedWaId : true;
  const showThread = isMobile ? !!selectedWaId : true;

  return (
    <div className="-mx-4 -my-4 h-[calc(100vh-56px-env(safe-area-inset-top))] sm:-mx-6 sm:-my-6 sm:h-[calc(100vh-64px-env(safe-area-inset-top))] lg:-mx-8 lg:-my-8">
      {isTutor && !isMobile && <TutorBar />}
      <div className={cn('flex', isTutor && !isMobile ? 'h-[calc(100%-56px)]' : 'h-full')}>
        {!isMobile && !isTutor && (
          <LabelsSidebar
            collapsed={sidebarCollapsed}
            onToggle={() => setSidebarCollapsed((v) => !v)}
          />
        )}
        {showList && <ConversationList className={isMobile ? 'w-full' : 'w-[320px]'} />}
        {showThread &&
          (isMobile ? (
            // Full-screen chat over the app bar on mobile (native-WhatsApp feel):
            // no double header; the chat header's back button returns to the list.
            <div className="fixed inset-0 z-40 bg-white pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
              <ChatWindow
                connected={wa.connected}
                onBack={() => setSelectedWaId(null)}
                onToggleInfo={isTutor ? undefined : toggleContactInfo}
                tutor={isTutor}
                className="h-full w-full"
              />
            </div>
          ) : (
            <ChatWindow
              connected={wa.connected}
              onToggleInfo={isTutor ? undefined : toggleContactInfo}
              tutor={isTutor}
              className="flex-1"
            />
          ))}
        {showContactInfo &&
          !isTutor &&
          (isMobile ? (
            <div className="fixed inset-0 z-50 bg-white pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
              <ContactInfoPanel onClose={closeContactInfo} />
            </div>
          ) : (
            <ContactInfoPanel onClose={closeContactInfo} />
          ))}
      </div>
      {!isTutor && <IncomingCallNotification />}
    </div>
  );
}
