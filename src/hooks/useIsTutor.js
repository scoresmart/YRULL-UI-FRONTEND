import { useAuthStore } from '../store/authStore';

/**
 * Team logins. A tutor (profiles.role = 'tutor') has the WhatsApp inbox only,
 * with the Enrolled students only. Staff (role 'staff', e.g. the front desk)
 * have the inbox only, with every chat. The backend and Supabase RLS enforce
 * this; the UI just hides what they can't use.
 */
export const TUTOR_HOME = '/whatsapp';
export const TEAM_ROLES = ['tutor', 'staff'];

export function isTutorProfile(profile) {
  return profile?.role === 'tutor';
}

export function isTeamProfile(profile) {
  return TEAM_ROLES.includes(profile?.role);
}

export function useIsTutor() {
  return useAuthStore((s) => isTutorProfile(s.profile));
}

/** A tutor or staff login: inbox only, no dashboard or settings. */
export function useIsTeamLogin() {
  return useAuthStore((s) => isTeamProfile(s.profile));
}
