import {createBrowserTransport,createWorkspaceApi,createScopedStorage} from '@alpha03123/vsummary-workspace-ui';
import {createLocalWorkspaceApi} from '../api/localWorkspaceApi';
import {createLocalWorkspaceEffects} from './model/LocalWorkspaceEffects';
// localImportActions is loaded on demand when import/media actions run.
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
    createActions(context){
      const importActionNames = [
        'onSelectLocalMedia','onRelinkVideo','onImportLocalSeries','onInitExternalCookie',
        'onLoadChaoxingStatus','onInitChaoxing','onCancelChaoxingInit','onLoadChaoxingCourses',
        'onImportChaoxingCourse','onCancelChaoxingImport','onImportLocalPlaygroundVideos','onImportSeriesVideos',
      ];
      let importModule = null;
      const loadImport = () => (importModule ??= import('./model/localImportActions'));
      const lazyImportActions = Object.fromEntries(importActionNames.map((name) => [
        name,
        (...args) => loadImport().then((m) => m.createLocalImportActions({ ...context, api })[name](...args)),
      ]));
      return {
        ...createWorkspaceSettingsActions({...context,api}),
        ...lazyImportActions,
      };
    },
    renderToolbar(controller){return <LocalVersionBadge api={api} onOpenUpdate={()=>controller.onOpenSettingsPanel('update')}/>;},
  };
}
