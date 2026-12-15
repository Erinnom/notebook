/**
 * Contexte d'authentification utilisateur (cookie de session).
 *
 * `useAuth()` expose l'utilisateur courant (ou null), l'état de chargement
 * et les actions `refresh`/`logout`. Les pages protégées utilisent
 * `RequireAuth` pour rediriger vers /login sur 401.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type JSX,
  type ReactNode,
} from 'react';
import { Navigate } from 'react-router';

import { api } from './api';
import { isApiError } from './api/client';
import type { User } from './api/types';

interface AuthState {
  user: User | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }): JSX.Element {
  const [state, setState] = useState<{ user: User | null; loading: boolean; error: string | null }>({
    user: null,
    loading: true,
    error: null,
  });

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const user = await api.me();
      setState({ user, loading: false, error: null });
    } catch (error) {
      if (isApiError(error) && error.status === 401) {
        setState({ user: null, loading: false, error: null });
      } else {
        setState((previous) => ({
          user: previous.user,
          loading: false,
          error: error instanceof Error ? error.message : String(error),
        }));
      }
    }
  }, []);

  const logout = useCallback(async (): Promise<void> => {
    try {
      await api.logout();
    } catch {
      // La session est peut-être déjà expirée ; on déconnecte côté client.
    }
    setState({ user: null, loading: false, error: null });
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const value = useMemo<AuthState>(() => ({ ...state, refresh, logout }), [state, refresh, logout]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth doit être utilisé dans <AuthProvider>');
  return context;
}

/** Garde de route : redirige vers /login si pas de session. */
export function RequireAuth({ children }: { children: ReactNode }): JSX.Element {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <div className="nb-page" role="status" aria-live="polite">
        <span className="nb-spinner" /> Chargement…
      </div>
    );
  }
  if (!user) return <Navigate to="/login" replace />;
  return <>{children}</>;
}