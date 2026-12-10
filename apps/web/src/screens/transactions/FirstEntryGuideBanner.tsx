import type { ReactNode } from 'react';
import type { TransactionTemplate } from '@zichan/core';
import { type OnboardingState, updateOnboarding } from '../../onboarding.js';
import type { AccountTask, Tab } from './helpers.js';
import styles from './FirstEntryGuideBanner.module.css';

export const firstEntryGuideActionsClass = styles.actions;

export interface FirstEntryGuideBannerProps {
  compactView: boolean;
  onboarding: OnboardingState;
  guideStep: number;
  guideSteps: readonly string[];
  guideKind?: string;
  hasEnabledCategoryPack: boolean;
  firstTemplate?: TransactionTemplate;
  guideDestinations: ReactNode;
  primaryCls: string;
  buttonCls: string;
  onDismiss: () => void;
  onShowGuideStep: (step: number) => void;
  onFinishOnboarding: () => void;
  onSetTab: (tab: Tab) => void;
  onOpenAccountTask: (task: AccountTask) => void;
  onOpenNewTransaction: () => void;
  onOpenCategoryPacks: () => void;
  onUpdateOnboarding: (next: OnboardingState) => void;
  onCreateFromTemplate: (template: TransactionTemplate) => void;
  onOpenOwnTemplate: () => void;
  onOpenTemplateCenter: () => void;
}

export function FirstEntryGuideBanner(props: FirstEntryGuideBannerProps) {
  const {
    compactView,
    onboarding,
    guideStep,
    guideSteps,
    guideKind,
    hasEnabledCategoryPack,
    firstTemplate,
    guideDestinations,
    primaryCls,
    buttonCls,
    onDismiss,
    onShowGuideStep,
    onFinishOnboarding,
    onSetTab,
    onOpenAccountTask,
    onOpenNewTransaction,
    onOpenCategoryPacks,
    onUpdateOnboarding,
    onCreateFromTemplate,
    onOpenOwnTemplate,
    onOpenTemplateCenter,
  } = props;

  return (
    <section className={`zc-first-entry-guide ${styles.guide}${compactView ? ` ${styles.guideMobile}` : ''}`} aria-label="首次记账引导">
      <div className={styles.header}>
        <span>新手指南 · {guideStep + 1}/{guideSteps.length}</span>
        <button type="button" onClick={onDismiss}>暂时收起</button>
      </div>
      <div className={styles.progress} aria-hidden="true">
        {guideSteps.map((step, index) => <span key={step} className={index <= guideStep ? styles.progressActive : ''} />)}
      </div>
      <div className={styles.content} aria-live="polite">
        {guideKind === 'accounts' && <>
          <h2>设置常用账户</h2>
          <p>想核对银行卡或钱包余额，可以先添加账户；系统预建的默认账户也能直接记账，这一步可以跳过。</p>
          <ol>
            <li>点“添加账户”，填写名称，选择银行卡、现金等账户类型。</li>
            <li>填入实际余额和截至时间，作为之后计算余额的起点。</li>
            <li>保存后在“账户”中设置默认支出、收入账户，再回到“{compactView ? '收支' : '流水'}”继续引导。</li>
          </ol>
          <p>系统预建的两个“其他”账户不提供对账；自行添加的账户可核对余额。</p>
          <div className={styles.actions}><button type="button" className={primaryCls} onClick={() => { onSetTab('accounts'); onOpenAccountTask({ kind: 'edit' }); }}>添加账户</button></div>
        </>}
        {guideKind === 'entry' && <>
          <h2>记第一笔{onboarding.firstTransactionRecorded ? ' · 已完成' : ''}</h2>
          {onboarding.firstTransactionRecorded
            ? <p>第一笔已经保存。点流水行可查看明细，再点“编辑”修改；接下来可以按需补充分类和模板。</p>
            : <p>先记一笔真实支出，例如今天的午餐。记账后就能在流水里查看金额和分类。</p>}
          <ol>
            <li>点“{onboarding.firstTransactionRecorded ? '再记一笔' : '记第一笔'}”，在弹窗中填写实际金额，确认币种。</li>
            <li>选择分类，核对日期和支出账户；备注、商户、附件等可以以后再补。</li>
            <li>点“保存”回到流水{!compactView && '，也可点“保存并继续”接着录入'}。{!compactView && !onboarding.firstTransactionRecorded && '首笔保存后指南会自动收起，可点“查看新手指南”继续。'}</li>
          </ol>
          <div className={styles.actions}><button type="button" className={primaryCls} onClick={onOpenNewTransaction}>{onboarding.firstTransactionRecorded ? '再记一笔' : '记第一笔'}</button></div>
        </>}
        {guideKind === 'categories' && <>
          <h2>按场景补充分类{hasEnabledCategoryPack ? ' · 已启用' : onboarding.categorySkipped ? ' · 已跳过' : ''}</h2>
          <p>常用的餐饮、交通等分类已经准备好。养宠、旅行等分类按需添加，不影响原有记录。</p>
          <ol>
            <li>点“查看扩展包”，在资料管理中选择需要的场景并启用。</li>
            <li>点“返回新手指南”继续；下次记账时就能选到新分类。</li>
          </ol>
          <div className={styles.actions}>
            <button type="button" className={primaryCls} onClick={onOpenCategoryPacks}>查看扩展包</button>
            {!onboarding.categorySkipped && !hasEnabledCategoryPack && <button type="button" className={buttonCls} onClick={() => onUpdateOnboarding(updateOnboarding(onboarding, { categorySkipped: true, mobileStep: guideStep + 1 }))}>暂不需要</button>}
          </div>
        </>}
        {guideKind === 'templates' && <>
          <h2>用模板快速记账{onboarding.templateUsed ? ' · 已体验' : ''}</h2>
          <p>模板适合午餐、通勤等重复支出。选择模板只会预填表单，确认保存才会记入账本。</p>
          <ol>
            <li>试用下方自带模板，或点“查看全部模板”选择其他模板。</li>
            <li>补上实际金额，核对分类和日期，再点“保存”。</li>
            <li>记过一笔后，可点“创建自己的模板”保存常用信息，下次从流水下方的模板入口使用。</li>
          </ol>
          <div className={styles.actions}>
            {firstTemplate && <button type="button" className={primaryCls} onClick={() => { onSetTab('records'); onCreateFromTemplate(firstTemplate); }}>试用{firstTemplate.name}模板</button>}
            {onboarding.firstTransactionRecorded && <button type="button" className={buttonCls} onClick={onOpenOwnTemplate}>创建自己的模板</button>}
            <button type="button" className={buttonCls} onClick={onOpenTemplateCenter}>查看全部模板</button>
          </div>
        </>}
        {guideKind === 'navigation' && <>
          <h2>找到常用功能</h2>
          <p>{onboarding.firstTransactionRecorded ? '你已经记下第一笔，入门操作已掌握。' : '基础操作已介绍完，随时可以开始记账。'}分类、模板和账户都可以以后再调整。</p>
          <p>{compactView
            ? '底栏是总览、收支、记一笔、资产、更多。“资产”进入资金账户、持仓与物品，“更多”进入账单与还款、资料管理和设置。点流水看明细，长按或左右滑动打开编辑、退款等操作，也可点行尾更多。'
            : '电脑从侧栏进入工作台、流水、账户、账单与还款、计划；资料管理维护分类、交易对象与模板。隐藏的模块可在“设置 → 记账 → 侧边栏与模块”启用。点流水行查看明细，再点“编辑”修改。'}</p>
          <details><summary>账单、物品和备份怎么用？</summary>
            <p>账单与还款可以独立记录；物品默认卡片，从“记录生命周期事件”购入配件、报废或登记云服务费用。请定期到“设置 → 本机”导出加密备份。</p>
            {guideDestinations}
          </details>
          <p>点“完成引导”后，教程及流水页的指南入口都会收起，不再自动显示。需要时可到“设置 → 记账 → 新手指南”重新查看。</p>
        </>}
      </div>
      <div className={styles.nav}>
        {guideStep > 0 && <button type="button" onClick={() => onShowGuideStep(guideStep - 1)}>上一步</button>}
        {guideStep < guideSteps.length - 1
          ? <button type="button" onClick={() => onShowGuideStep(guideStep + 1)}>{guideKind === 'entry' && !onboarding.firstTransactionRecorded ? '稍后再记，下一步' : '下一步'}</button>
          : <button type="button" className={primaryCls} onClick={onFinishOnboarding}>完成引导</button>}
      </div>
    </section>
  );
}
