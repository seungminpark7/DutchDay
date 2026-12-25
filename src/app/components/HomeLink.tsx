import { ChevronLeft } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useGoHome } from '../go-home';

/** 머리글의 '홈으로'. 새 탭으로 여는 클릭은 링크 그대로 두고, 나머지는 히스토리를 되감는다. */
export function HomeLink() {
  const goHome = useGoHome();
  return (
    <Link
      to="/"
      aria-label="홈으로"
      className="flex size-11 items-center justify-center"
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        void goHome();
      }}
    >
      <ChevronLeft aria-hidden />
    </Link>
  );
}
