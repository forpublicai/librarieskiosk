'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
import { readChatStream } from '@/lib/sseLines';
import { useRouter } from 'next/navigation';
import { isCurrentSession, useAuth } from '@/components/AuthProvider';
import Header from '@/components/Header';
import GuidePanel from '@/components/GuidePanel';
import AssistantReply from '@/components/AssistantReply';
import CoachmarkTour from '@/components/CoachmarkTour';
import HistoryList from '@/components/HistoryList';
import ToolLayout from '@/components/ToolLayout';
import Button from '@/components/ui/Button';
import ChatMessage from '@/components/ui/ChatMessage';
import Chip from '@/components/ui/Chip';
import { usePromptPrivacy } from '@/components/PromptPrivacy';
import Composer from '@/components/ui/Composer';
import { CHAT_STARTERS, type ChatStarter } from '@/lib/chatStarters';
import { loadGuestState, saveGuestState } from '@/lib/guestSession';
import { recentMessages, type Message } from '@/lib/messageLimits';
import modelConfig from '@/config/models.json';

interface ConversationSummary {
    id: string;
    title: string;
    updatedAt: string;
}

const GUEST_KEY = 'chat';

interface GuestChatState {
    messages: Message[];
    activeConvId: string | null;
}

export default function ChatPage() {
    const { user, token, refreshUser, isLoading } = useAuth();
    const router = useRouter();
    const [messages, setMessages] = useState<Message[]>([]);
    const privacy = usePromptPrivacy();
    const [input, setInput] = useState('');
    // The task the patron picked, until they send it or empty the box.
    const [starter, setStarter] = useState<ChatStarter | null>(null);
    const [phase, setPhase] = useState<'idle' | 'waiting' | 'streaming'>('idle');
    const busy = phase !== 'idle';
    const [conversations, setConversations] = useState<ConversationSummary[]>([]);
    const [activeConvId, setActiveConvId] = useState<string | null>(null);
    const messagesEndRef = useRef<HTMLDivElement>(null);
    const [inputError, setInputError] = useState('');
    const [saveFailed, setSaveFailed] = useState(false);
    const [guideOpen, setGuideOpen] = useState(false);
    const abortRef = useRef<AbortController | null>(null);
    // Error replies this page made in this visit, so only they show as a failure notice.
    const [errorReplies, setErrorReplies] = useState<string[]>([]);
    // Read out once by screen readers when a reply ends, instead of every streamed word.
    const [announcement, setAnnouncement] = useState('');
    const isGuest = user?.role === 'GUEST';
    const hydratedRef = useRef(false);

    useEffect(() => {
        if (!isLoading && !user) router.push('/');
    }, [user, isLoading, router]);

    useEffect(() => {
        messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }, [messages, busy]); // The Copy and Print row appears when streaming ends.

    useEffect(() => {
        if (!user || hydratedRef.current) return;
        hydratedRef.current = true;
        if (user.role === 'GUEST') {
            const saved = loadGuestState<GuestChatState>(GUEST_KEY);
            if (saved) {
                if (saved.messages?.length) setMessages(saved.messages);
                if (saved.activeConvId) setActiveConvId(saved.activeConvId);
            }
        }
    }, [user]);

    useEffect(() => {
        if (!isGuest || !hydratedRef.current) return;
        saveGuestState<GuestChatState>(GUEST_KEY, { messages, activeConvId });
    }, [isGuest, messages, activeConvId]);

    const loadConversations = useCallback(async () => {
        try {
            const res = await fetch('/api/conversations?mode=chat', {
                headers: { Authorization: `Bearer ${token}` },
            });
            if (res.ok) {
                const data = await res.json();
                setConversations(data.conversations);
            }
        } catch { /* ignore */ }
    }, [token]);

    useEffect(() => {
        if (token && !isGuest) loadConversations();
    }, [token, isGuest, loadConversations]);

    const loadConversation = async (id: string) => {
        try {
            const res = await fetch(`/api/conversations/${id}`, {
                headers: { Authorization: `Bearer ${token}` },
            });
            if (res.ok) {
                const data = await res.json();
                privacy.clear();
                setInputError('');
                setSaveFailed(false);
                setMessages(data.conversation.messages as Message[]);
                setActiveConvId(id);
            }
        } catch { /* ignore */ }
    };

    const saveConversation = async (msgs: Message[], convId: string | null) => {
        if (!isCurrentSession(token) || msgs.length === 0) return;
        if (isGuest) return; // Guests persist via sessionStorage, not the DB.
        const title = msgs[0]?.content.slice(0, 60) || 'New Chat';
        try {
            if (convId) {
                const res = await fetch(`/api/conversations/${convId}`, {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                    body: JSON.stringify({ messages: msgs, title }),
                });
                setSaveFailed(!res.ok);
            } else {
                const res = await fetch('/api/conversations', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                    body: JSON.stringify({ mode: 'chat', title, messages: msgs }),
                });
                setSaveFailed(!res.ok);
                if (res.ok) {
                    const data = await res.json();
                    setActiveConvId(data.conversation.id);
                    if (isCurrentSession(token)) await loadConversations();
                }
            }
        } catch {
            setSaveFailed(true);
        }
    };

    const changeInput = (value: string) => {
        setInput(value);
        if (!value) setStarter(null);
    };

    const pickStarter = (picked: ChatStarter) => {
        setInput(picked.prompt);
        setStarter(picked);
        document.getElementById('lk-composer')?.focus();
    };

    const handleNewChat = () => {
        privacy.clear();
        setInputError('');
        setSaveFailed(false);
        setMessages([]);
        setActiveConvId(null);
        setAnnouncement('');
    };

    const handleDeleteConversation = async (id: string) => {
        try {
            await fetch(`/api/conversations/${id}`, {
                method: 'DELETE',
                headers: { Authorization: `Bearer ${token}` },
            });
            setConversations((prev) => prev.filter((c) => c.id !== id));
            if (activeConvId === id) handleNewChat();
        } catch { /* ignore */ }
    };

    const handleExport = (format: 'text' | 'json') => {
        if (messages.length === 0) return;
        let content: string, filename: string, mime: string;
        if (format === 'json') {
            content = JSON.stringify(messages, null, 2);
            filename = 'chat-export.json';
            mime = 'application/json';
        } else {
            content = messages.map((m) => `${m.role === 'user' ? 'You' : 'AI'}: ${m.content}`).join('\n\n---\n\n');
            filename = 'chat-export.txt';
            mime = 'text/plain';
        }
        const blob = new Blob([content], { type: mime });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = filename; a.click();
        URL.revokeObjectURL(url);
    };

    const sendMessage = async (content: string, sendAnyway = false) => {
        if (!content.trim() || busy) return;

        const userMessage: Message = { role: 'user', content: content.trim() };
        const newMessages = [...messages, userMessage];
        let accepted = false;
        setInputError('');
        setPhase('waiting');
        setAnnouncement('');

        const controller = new AbortController();
        abortRef.current = controller;
        let assistantContent = '';
        let outcome = '';

        try {
            const res = await fetch('/api/chat', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                    ...privacy.headers(sendAnyway),
                },
                body: JSON.stringify({ messages: recentMessages(newMessages, 'chat') }),
                signal: controller.signal,
            });

            if (!res.ok) {
                const data = await res.json().catch(() => ({}));
                if (privacy.stopped(data)) return;
                // An input or request limit stopped this draft before the privacy check.
                if ([400, 413, 429].includes(res.status)) {
                    setInputError(data.error || 'Please try again.');
                    return;
                }
                setMessages(newMessages);
                throw new Error(data.error || 'Please try again.');
            }

            accepted = true;
            setInput('');
            setStarter(null);
            setMessages(newMessages);
            await readChatStream(res, (delta) => {
                if (!assistantContent) setPhase('streaming');
                assistantContent += delta;
                setMessages([...newMessages, { role: 'assistant', content: assistantContent }]);
            });

            const finalContent = assistantContent.trim().length > 0
                ? assistantContent
                : 'The assistant didn’t return a response. Please try sending your message again.';
            const finalMessages = [...newMessages, { role: 'assistant' as const, content: finalContent }];
            setMessages(finalMessages);
            await saveConversation(finalMessages, activeConvId);
            outcome = assistantContent.trim() ? 'Answer ready' : finalContent;
            await refreshUser();
        } catch (err) {
            if (controller.signal.aborted) {
                if (!accepted) return;
                // Stopped by the patron: keep what arrived so far.
                const stoppedMessages = assistantContent.trim()
                    ? [...newMessages, { role: 'assistant' as const, content: assistantContent }]
                    : newMessages;
                setMessages(stoppedMessages);
                await saveConversation(stoppedMessages, activeConvId);
                outcome = 'Answer stopped';
                await refreshUser();
            } else {
                const errorContent = `Error: ${err instanceof Error ? err.message : 'Something went wrong'}`;
                setErrorReplies((prev) => [...prev, errorContent]);
                setMessages((prev) => [...prev, {
                    role: 'assistant',
                    content: errorContent,
                }]);
            }
        } finally {
            abortRef.current = null;
            setPhase('idle');
            setAnnouncement(outcome);
        }
    };

    if (isLoading || !user) return null;

    return (
        <div className="page-container">
            <Header title="Chat" tool="chat" actions={
                <Button
                    variant="quiet"
                    icon="help"
                    aria-pressed={guideOpen}
                    onClick={() => setGuideOpen(o => !o)}
                    data-tour="guide-btn"
                >
                    Learning guide
                </Button>
            } />

            <ToolLayout
                sidebarLabel="Conversations"
                sidebarTour="chat-sidebar"
                sidebar={
                    <>
                        <Button variant="secondary" icon="plus" block onClick={handleNewChat} data-drawer-close>
                            Start a new chat
                        </Button>
                        {isGuest ? (
                            <p className="lk-tool__note">Guest chats are not saved after you leave.</p>
                        ) : conversations.length === 0 ? (
                            <p className="lk-tool__note">Your past chats will show here.</p>
                        ) : (
                            <HistoryList
                                items={conversations}
                                activeId={activeConvId}
                                icon="chat"
                                noun="chat"
                                onSelect={loadConversation}
                                onDelete={handleDeleteConversation}
                            />
                        )}
                        {messages.length > 0 && (
                            <div className="lk-tool__footer">
                                <p className="lk-tool__footer-label">Download this chat</p>
                                <Button variant="quiet" icon="download" onClick={() => handleExport('text')}>As a text file</Button>
                                <Button variant="quiet" icon="download" onClick={() => handleExport('json')}>As a JSON file</Button>
                            </div>
                        )}
                    </>
                }
                after={<GuidePanel tool="chat" isOpen={guideOpen} onClose={() => setGuideOpen(false)} />}
            >
                <div className="lk-thread" data-tour="chat-messages">
                    <div className="lk-thread__inner">
                        {messages.length === 0 && (
                            <div className="lk-empty">
                                <h1 className="lk-display">What would you like to ask?</h1>
                                <p>Ask a question, get help writing, or plan something. Chat is free.</p>
                            </div>
                        )}
                        {messages.map((msg, i) => (
                            msg.role === 'assistant' ? (
                                <AssistantReply
                                    key={i}
                                    content={msg.content}
                                    failed={errorReplies.includes(msg.content)}
                                    streaming={phase === 'streaming' && i === messages.length - 1}
                                />
                            ) : (
                                <ChatMessage key={i} role="user">{msg.content}</ChatMessage>
                            )
                        ))}
                        {phase === 'waiting' && <ChatMessage thinking />}
                        <div ref={messagesEndRef} />
                    </div>
                </div>
                <p className="lk-sr" role="status">{announcement}</p>

                <div className="lk-dock" data-tour="chat-input">
                    <div className="lk-dock__inner">
                        {messages.length === 0 && !input && (
                            <div className="lk-chips" role="group" aria-label="Example questions">
                                {CHAT_STARTERS.map(s => (
                                    <Chip key={s.label} onClick={() => pickStarter(s)}>{s.label}</Chip>
                                ))}
                            </div>
                        )}
                        {saveFailed && <p role="alert">We couldn’t save this chat.</p>}
                        {inputError && <p role="alert">{inputError}</p>}
                        {privacy.notice(() => sendMessage(input, true))}
                        <Composer
                            clearOnSend={false}
                            value={input}
                            onChange={(value) => { privacy.clear(); setInputError(''); changeInput(value); }}
                            onSend={sendMessage}
                            busy={busy}
                            onStop={() => abortRef.current?.abort()}
                            placeholder="Ask anything…"
                            hint={`Using ${modelConfig.chat.label}. Press Enter to send. Shift + Enter for a new line.`}
                            autoFocus
                        />
                        <div role="status">
                            {messages.length === 0 && starter && (
                                <p className="lk-composer__hint">Change the words in [brackets] to fit you. {starter.caution}</p>
                            )}
                        </div>
                    </div>
                </div>
            </ToolLayout>
            <CoachmarkTour tool="chat" />
        </div>
    );
}
