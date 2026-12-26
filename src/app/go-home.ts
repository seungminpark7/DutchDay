import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { goHome } from './sheet-history';

/** 앱 안에서 홈으로 갈 때는 모두 이것을 쓴다. `navigate('/')` 를 직접 부르지 않는다. */
export function useGoHome(): () => Promise<void> {
  const navigate = useNavigate();
  return useCallback(() => goHome(() => navigate('/', { replace: true })), [navigate]);
}
