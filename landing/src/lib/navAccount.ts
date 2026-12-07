import type {ApprovalStatus} from './accountStatus.ts';

export interface NavAccountActionInput {
  hasAccount: boolean;
  emailConfirmed: boolean;
  approval: ApprovalStatus | null;
}

export interface NavAccountAction {
  kind: 'account' | 'login';
  label: 'My Account' | 'Login';
  href: string;
}

/**
 * Determine the primary navbar action button on the marketing site:
 *  - When a registered customer account is signed in, email-verified, and
 *    approved (ready to download SamTillPOS.exe), show "My Account" (#/account).
 *  - If no account is detected (or the account is not yet ready), show "Login".
 */
export function resolveNavAccountAction(
  input: NavAccountActionInput,
  loginUrl = '/app/login',
): NavAccountAction {
  if (input.hasAccount && input.emailConfirmed && input.approval === 'approved') {
    return {
      kind: 'account',
      label: 'My Account',
      href: '#/account',
    };
  }
  return {
    kind: 'login',
    label: 'Login',
    href: loginUrl,
  };
}
