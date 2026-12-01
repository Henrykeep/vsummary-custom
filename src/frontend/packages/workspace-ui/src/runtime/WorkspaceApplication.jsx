import {WorkspaceProvider,useWorkspaceRuntime} from './WorkspaceProvider';
import {useWorkspaceController} from '../workspace/model/useWorkspaceController';
import {WorkspacePage} from '../workspace/ui/WorkspacePage';
import {buildWorkspacePageModel} from '../workspace/ui/workspacePageModel';

export function WorkspaceApplication() {
  const {host}=useWorkspaceRuntime();
  const controller=useWorkspaceController();
  const page=buildWorkspacePageModel(controller);
  const Effects=host.Effects;
  return <>
    {Effects && <Effects state={controller.state} dispatch={controller.dispatch}/>}
    <WorkspacePage page={page} panels={host.panels} brand={host.renderBrand?.(controller,page)} toolbarExtras={host.renderToolbar?.(controller,page)} toolbarTrailing={host.renderToolbarTrailing?.(controller,page)} toolbarButtons={host.toolbarButtons} sidebarHeader={host.renderSidebarHeader?.(controller,page)} sidebarFooter={host.renderSidebarFooter?.(controller,page)}/>
  </>;
}

export function WorkspaceApp({host}) {
  return <WorkspaceProvider host={host}><WorkspaceApplication/></WorkspaceProvider>;
}
