import {createContext, useContext, useEffect, useMemo, useState} from 'react';
import {createWorkspaceDataEffects} from '../workspace/model/useWorkspaceDataEffects';
import {createWorkspaceContentActionFactory} from '../workspace/model/workspaceContentActions';
import {useReaderPreferences} from '../workspace/model/useReaderPreferences';

const WorkspaceContext = createContext(null);

export function WorkspaceProvider({host, children}) {
  if (!host?.api || !host.storage) throw new Error('Workspace host requires an API client and scoped storage.');
  const [readerOwner, setReaderOwner] = useState(null);
  const readerPreferences = useReaderPreferences({api: host.api, owner: readerOwner});
  const factories = useMemo(() => ({
    host, api: host.api,
    useDataEffects: createWorkspaceDataEffects(host.api),
    createContentActions: createWorkspaceContentActionFactory(host.api),
  }), [host]);
  const runtime = useMemo(() => ({...factories, readerPreferences, setReaderOwner}), [factories, readerPreferences]);
  useEffect(() => () => host.api.dispose(), [host]);
  return <WorkspaceContext.Provider value={runtime}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspaceRuntime() {
  const runtime=useContext(WorkspaceContext);
  if (!runtime) throw new Error('Workspace components must be rendered inside WorkspaceProvider.');
  return runtime;
}
