import React, { useMemo } from 'react';
import { Location, useLocation, useNavigate, useParams, useResolvedPath } from 'react-router-dom';

// Compatibility layer which keeps the React Router v5 style props
// (history, location, match) for class components on React Router v6.

type To = string | { pathname?: string; search?: string; hash?: string; state?: any };

export interface RouteHistory {
  push(to: To, state?: any): void;
  replace(to: To, state?: any): void;
  goBack(): void;
}

export interface RouteMatch<Params> {
  params: Params;
  url: string;
  path: string;
  isExact: boolean;
}

export interface RouteComponentProps<Params extends { [K in keyof Params]?: string } = {}> {
  history: RouteHistory;
  location: Location;
  match: RouteMatch<Params>;
}

interface RouteErrorBoundaryProps {
  resetKey: string;
  children: React.ReactNode;
}

interface RouteErrorBoundaryState {
  hasError: boolean;
}

class RouteErrorBoundary extends React.Component<RouteErrorBoundaryProps, RouteErrorBoundaryState> {
  state: RouteErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): RouteErrorBoundaryState {
    return { hasError: true };
  }

  componentDidUpdate(prevProps: RouteErrorBoundaryProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error('Route loading failed:', error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div style={{ padding: '2rem', textAlign: 'center' }}>
          <p>頁面載入失敗，請重新整理。</p>
          <button type="button" onClick={() => window.location.reload()}>
            重新整理
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}

export function RouteAdapter({ component: C, params }: {
  component: React.ComponentType<any>;
  // Extra params, e.g. a constant route type replacing v5 regex-constrained params.
  params?: { [key: string]: string };
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const routeParams = useParams();
  // Pathname of the matched route (correct even for views kept alive but hidden by Ionic).
  const url = useResolvedPath('.').pathname;

  const history = useMemo<RouteHistory>(() => {
    const go = (replace: boolean) => (to: To, state?: any) => {
      if (typeof to === 'string') {
        navigate(to, { replace, state });
      } else {
        navigate({ pathname: to.pathname, search: to.search, hash: to.hash }, { replace, state: to.state ?? state });
      }
    };
    return { push: go(false), replace: go(true), goBack: () => navigate(-1) };
  }, [navigate]);

  const match = { params: { tab: url.split('/')[1], ...routeParams, ...params }, url, path: url, isExact: true };

  return (
    <RouteErrorBoundary resetKey={location.pathname}>
      <React.Suspense fallback={null}>
        <C history={history} location={location} match={match} />
      </React.Suspense>
    </RouteErrorBoundary>
  );
}
