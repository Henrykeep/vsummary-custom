import {createBrowserTransport,createWorkspaceApi,createScopedStorage} from '@alpha03123/vsummary-workspace-ui';
import {createLocalWorkspaceApi} from '../api/localWorkspaceApi';
import {createLocalWorkspaceEffects} from './model/LocalWorkspaceEffects';
import {createLocalImportActions} from './model/localImportActions';
import {createWorkspaceSettingsActions} from './model/workspaceSettingsActions';
import {defaultLocalUiSettings} from './model/localUiSettings';
import {LocalSettingsPanel,LocalUsagePanel,LocalImportPanel} from './ui/LocalPanels';
import {LocalVersionBadge} from './ui/LocalVersionBadge';
import {LocalProductBrand} from './ui/LocalProductBrand';

export function createLocalHost() {
  const coreApi=createWorkspaceApi(createBrowserTransport());
  const api=createLocalWorkspaceApi(coreApi);
  return {
    api:coreApi,
    features:{studyPackExport:true},
    exportStudyPack(request,{signal}={}){return coreApi.fetchJson('/api/local/study-packs/reading-marks',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(request),signal,
    });},
    storage:createScopedStorage('vsummary:local-installation'),
    initialUi:defaultLocalUiSettings,
    Effects:createLocalWorkspaceEffects(api),
    panels:{Settings:LocalSettingsPanel,Usage:LocalUsagePanel,Import:LocalImportPanel},
    renderBrand(){return <LocalProductBrand/>;},
    createActions(context){return {
      ...createWorkspaceSettingsActions({...context,api}),
      ...createLocalImportActions({...context,api}),
    };},
    renderToolbar(controller){return <LocalVersionBadge api={api} onOpenUpdate={()=>controller.onOpenSettingsPanel('update')}/>;},
  };
}
