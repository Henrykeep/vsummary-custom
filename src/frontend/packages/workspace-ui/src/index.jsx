import "./styles.css";
export {useWorkspaceController} from "./workspace/model/useWorkspaceController";
export {createWorkspaceApi} from "./workspace/model/workspaceApi";
export {isBilibiliInboxSeries} from "./workspace/model/workspaceControllerConstants";
export {AI_SUMMARY_TEMPLATES,DEFAULT_AI_SUMMARY_TEMPLATE} from "./workspace/model/aiSummaryTemplates";
export {ChatDrawer} from "./workspace/ui/WorkspaceLazyExports";
export {WorkspaceConfirmDialog} from "./workspace/ui/shared/WorkspaceConfirmDialog";
export {WorkspaceExpandableSelect} from "./workspace/ui/shared/WorkspaceExpandableSelect";
export {WorkspaceRenameDialog} from "./workspace/ui/shared/WorkspaceRenameDialog";
export {WorkspaceProviderSelect} from "./workspace/ui/shared/WorkspaceSettingsControls";
export {WorkspaceSettingRow} from "./workspace/ui/shared/WorkspaceSettingsControls";
export {WorkspaceReaderPreferencesControls} from "./workspace/ui/WorkspaceLazyExports";
export {WorkspaceAdvancedSettings} from "./workspace/ui/shared/WorkspaceSettingsControls";
export {WorkspaceToggleSwitch} from "./workspace/ui/shared/WorkspaceSettingsControls";
export {WorkspaceSegmentedControl} from "./workspace/ui/shared/WorkspaceSettingsControls";
export {WorkspaceMultiSelect} from "./workspace/ui/shared/WorkspaceSettingsControls";
export {WorkspaceTextInput} from "./workspace/ui/shared/WorkspaceSettingsControls";
export {WorkspaceSelect} from "./workspace/ui/shared/WorkspaceSettingsControls";
export {WorkspaceStateBlock} from "./workspace/ui/shared/WorkspaceStateBlock";
export {
  WorkspaceGenerationOverlay,
  WorkspaceMarkdownMessage,
  MindmapCanvas,
} from "./workspace/ui/WorkspaceLazyExports";
export {WorkspacePage} from "./workspace/ui/WorkspacePage";
export {WorkspaceErrorBoundary} from "./workspace/ui/WorkspaceErrorBoundary";
export {buildWorkspacePageModel} from "./workspace/ui/workspacePageModel";
export {WorkspaceVideoScopePane} from "./workspace/ui/WorkspaceVideoScopePane";
export {staggerContainer} from "./lib/animations";
export {fadeUpVariant} from "./lib/animations";
export {popScaleVariant} from "./lib/animations";
export {blurVariant} from "./lib/animations";
export {WorkspaceProvider,useWorkspaceRuntime} from "./runtime/WorkspaceProvider";
export {createBrowserTransport,createScopedStorage} from "./runtime/browserTransport";
export {WorkspaceApp,WorkspaceApplication} from "./runtime/WorkspaceApplication";

export {WorkspaceDialog} from './workspace/ui/shared/WorkspaceDialog';
export {WorkspaceDisclosure} from './workspace/ui/shared/WorkspaceDisclosure';
export {WorkspaceGenerationStylePicker} from './workspace/ui/shared/WorkspaceGenerationStylePicker';
export {WorkspaceImportSelection} from './workspace/ui/shared/WorkspaceImportSelection';
export {WorkspaceOverflowMenu} from './workspace/ui/shared/WorkspaceOverflowMenu';
export {WorkspaceSelectionBar} from './workspace/ui/shared/WorkspaceSelectionControls';
export {WorkspaceMetricCard} from './workspace/ui/shared/WorkspaceMetricCard';
export {WorkspaceToolbar} from './workspace/ui/WorkspaceToolbar';
export {useFocusTrap} from './shared/lib/useFocusTrap';
export {WorkspaceUsagePage,WorkspaceUsageAnalytics} from './workspace/ui/WorkspaceUsagePage';
export {createVisiblePoller} from './shared/lib/visiblePoller';
export {UI_STYLE_PRESETS,DEFAULT_UI_STYLE,UI_STYLE_STORAGE_KEY,normalizeUiStyle,loadUiStyle,applyUiStyle,setUiStyle,useUiStyle} from './workspace/model/uiStylePresets';
