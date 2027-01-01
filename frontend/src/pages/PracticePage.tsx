import { useState } from 'react';
import { Radio, Tabs } from '@arco-design/web-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { QuizPage } from './QuizPage';
import { QuestionStudyPage } from './QuestionStudyPage';
import { KnowledgeMemorizePanel } from './knowledge/KnowledgeMemorizePanel';
import { usePersistSlice } from '../hooks/useViewState';
import { readPageSlice } from '../lib/viewState';
import type { MemorizeTarget, PracticeTab } from '../lib/viewState';

/** 「练习」页：刷题 / 背诵两种模式的合并入口；背诵内含「背题（题库）」与「背知识点」两个子模式。 */
export function PracticePage({ initialTab }: { initialTab?: PracticeTab }): JSX.Element {
  const location = useLocation();
  const target = location.state?.memorizeTarget;
  const requested = target === 'knowledge' || target === 'questions' ? target : undefined;
  return <PracticeTabs key={location.key} initialTab={requested ? 'memorize' : initialTab}
    target={requested ?? (initialTab === 'memorize' && location.search ? 'questions' : undefined)} />;
}

function PracticeTabs({ initialTab, target }: { initialTab?: PracticeTab; target?: MemorizeTarget }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [tab, setTab] = useState<PracticeTab>(() => initialTab ?? readPageSlice('practice').tab ?? 'quiz');
  const [memorizeTarget, setMemorizeTarget] = useState<MemorizeTarget>(
    () => target ?? readPageSlice('practice').memorizeTarget ?? 'questions'
  );
  // 手动切换模式后，原来的排程、题库选题等入口参数不能交给另一个页面。
  function switchTab(next: PracticeTab) {
    if (location.search) navigate(next === 'quiz' ? '/quiz' : '/memorize', { replace: true });
    else setTab(next);
  }
  usePersistSlice('practice', { tab, memorizeTarget });

  return (
    <div className="practice-page">
      <Tabs
        className="practice-tabs"
        type="line"
        size="large"
        activeTab={tab}
        onChange={(key) => switchTab(key as PracticeTab)}
      >
        <Tabs.TabPane key="quiz" title="刷题">
          {tab === 'quiz' && <QuizPage />}
        </Tabs.TabPane>
        <Tabs.TabPane key="memorize" title="背诵">
          <div className="memorize-mode-bar">
            <Radio.Group type="button" value={memorizeTarget} onChange={(value) => {
              if (location.search) navigate('/memorize', { replace: true, state: { memorizeTarget: value } });
              else setMemorizeTarget(value as MemorizeTarget);
            }}>
              <Radio value="questions">背题（题库）</Radio>
              <Radio value="knowledge">背知识点</Radio>
            </Radio.Group>
          </div>
          {tab === 'memorize' && (memorizeTarget === 'questions' ? <QuestionStudyPage /> : <KnowledgeMemorizePanel />)}
        </Tabs.TabPane>
      </Tabs>
    </div>
  );
}
