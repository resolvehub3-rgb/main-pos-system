import React, {useEffect, useRef, useState} from 'react';
import {CustomerDisplayModal} from './CustomerDisplayModal';
import {
  announceDisplayClosed,
  pingCustomerDisplay,
  sendDisplayMomoPhoneInput,
  sendDisplayMomoPhoneSubmit,
  sessionIdFromSearch,
  subscribeCustomerDisplay,
  DISPLAY_PING_INTERVAL_MS,
} from '../lib/customerDisplayChannel';
import type {CustomerDisplayState} from '../types';

/** A display with no state for this long reports "Waiting for the till…". */
const LINK_TIMEOUT_MS = DISPLAY_PING_INTERVAL_MS * 2 + 1000;

export const CustomerDisplayWindow: React.FC = () => {
  const [state, setState] = useState<CustomerDisplayState | null>(null);
  const [linkLive, setLinkLive] = useState(false);
  const lastStateAtRef = useRef<number>(0);
  // One session id for this window's whole life (read once from the URL).
  const sessionRef = useRef<string | null>(
    typeof window !== 'undefined' ? sessionIdFromSearch(window.location.search) : null,
  );

  useEffect(() => {
    const sessionId = sessionRef.current;

    // The subscribe call announces this window, so the cashier replies with
    // the current cart even if it changed before we were listening.
    const unsubscribe = subscribeCustomerDisplay((next) => {
      lastStateAtRef.current = Date.now();
      setLinkLive(true);
      setState(next);
    }, sessionId);

    // Heartbeat: keeps the till's copy fresh (a cashier window that just
    // reloaded answers with the current cart) and proves the link is alive.
    const ping = window.setInterval(() => {
      pingCustomerDisplay(sessionId);
    }, DISPLAY_PING_INTERVAL_MS);

    // Re-evaluate the link indicator on the same cadence.
    const linkCheck = window.setInterval(() => {
      setLinkLive(Date.now() - lastStateAtRef.current < LINK_TIMEOUT_MS);
    }, 2000);

    const unsubscribeFullscreen = () => {};

    return () => {
      announceDisplayClosed(sessionId);
      unsubscribe();
      unsubscribeFullscreen();
      window.clearInterval(ping);
      window.clearInterval(linkCheck);
    };
  }, []);

  return (
    <CustomerDisplayModal
      state={{
        tenantName: state?.tenantName || 'SamTill POS',
        ...(state?.tenantLogo ? {tenantLogo: state.tenantLogo} : {}),
        items: state?.items ?? [],
        subtotal: state?.subtotal ?? 0,
        discountTotal: state?.discountTotal ?? 0,
        taxTotal: state?.taxTotal ?? 0,
        totalAmount: state?.totalAmount ?? 0,
        ...(state?.payment ? {payment: state.payment} : {}),
        ...(state?.momoPrompt ? {momoPrompt: state.momoPrompt} : {}),
      }}
      linkLive={linkLive}
      onMomoKeypadChange={(phone) => sendDisplayMomoPhoneInput(phone, sessionRef.current)}
      onMomoSubmit={(phone) => sendDisplayMomoPhoneSubmit(phone, sessionRef.current)}
    />
  );
};
