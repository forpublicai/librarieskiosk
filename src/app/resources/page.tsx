'use client';

import { QRCodeSVG } from 'qrcode.react';
import { useAuth } from '@/components/AuthProvider';
import InfoHeader from '@/components/InfoHeader';
import { ButtonLink } from '@/components/ui/Button';
import Notice from '@/components/ui/Notice';
import Spinner from '@/components/ui/Spinner';
import { useLibraryResources } from '@/hooks/useLibraryResources';

export default function ResourcesPage() {
    const { token, isLoading } = useAuth();
    const { resources, failed } = useLibraryResources(token, !isLoading);
    const hasLinks = !!resources?.links.length;

    return (
        <div className="lk-info">
            <InfoHeader current="/resources" />

            <main className="lk-page">
                <div>
                    <h1 className="lk-title">Resources</h1>
                    {resources?.library && <p className="lk-page__meta">{resources.library}</p>}
                </div>

                {!resources && !failed && <Spinner label="Loading…" />}
                {failed && (
                    <Notice tone="danger" title="This page did not load">
                        Please try again, or ask a librarian.
                    </Notice>
                )}

                {resources?.notice && (
                    <Notice title="From your library">
                        <span className="lk-resources__notice">{resources.notice}</span>
                    </Notice>
                )}

                {hasLinks && (
                    <section className="lk-info__section" aria-labelledby="links">
                        <div>
                            <h2 id="links" className="lk-heading">Open these on your phone</h2>
                            <p className="lk-row__body">Point your phone’s camera at a code.</p>
                        </div>
                        <ul className="lk-rows">
                            {resources.links.map((link, i) => (
                                <li key={i} className="lk-row">
                                    <div className="lk-row__text">
                                        <p className="lk-row__title">
                                            <a className="lk-link lk-resources__title" href={link.url} target="_blank" rel="noopener noreferrer">
                                                {link.title}
                                            </a>
                                        </p>
                                        {link.description && <p className="lk-row__body">{link.description}</p>}
                                        <p className="lk-fine lk-resources__url">{link.url}</p>
                                    </div>
                                    {/* Drawn in the browser. Always dark on white, so phones can read it in either theme. */}
                                    <QRCodeSVG
                                        className="lk-resources__qr"
                                        value={link.url}
                                        title={`QR code for ${link.title}`}
                                        size={176}
                                        marginSize={4}
                                    />
                                </li>
                            ))}
                        </ul>
                    </section>
                )}

                {resources && !resources.notice && !hasLinks && (
                    <p className="lk-lead">
                        Your library has not added anything here yet. Please ask a librarian about classes and other help.
                    </p>
                )}

                <div className="lk-home__actions">
                    <ButtonLink variant="secondary" icon="help" href="/getting-started">Read how to get started</ButtonLink>
                    <ButtonLink variant="quiet" href="/faqs">See the FAQs</ButtonLink>
                </div>
            </main>
        </div>
    );
}
