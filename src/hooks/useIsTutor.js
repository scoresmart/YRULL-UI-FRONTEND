import { useAuthStore } from '../store/authStore';

/**
 * A tutor login (profiles.role = 'tutor'): the WhatsApp inbox only, with the
 * Enrolled students only. The backend and Supabase RLS enforce this; the UI
 * just hides what a tutor can't use.
 */
export const TUTOR_HOME = '/whatsapp';

export function isTutorProfile(profile) {
  return profile?.role === 'tutor';
}

export function useIsTutor() {
  return useAuthStore((s) => isTutorProfile(s.profile));
}
