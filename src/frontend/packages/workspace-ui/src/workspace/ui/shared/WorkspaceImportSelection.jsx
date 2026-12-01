import {useEffect,useMemo,useState} from 'react';
import {Check,Search,X} from 'lucide-react';
import {WorkspaceDialog} from './WorkspaceDialog';
import './workspaceImportSelection.css';

function formatDuration(seconds){
 const total=Math.ceil(seconds);
 return `${Math.floor(total/60)} 分 ${total%60} 秒`;
}

/** Hosts own the selection and commit; this surface never imports anything. */
export function WorkspaceImportSelection({open,items,selectedIds,onChange,onConfirm,onClose,pending=false,title='确认导入',confirmLabel='导入所选视频',sessionKey,returnFocusRef}){
 const [search,setSearch]=useState('');
 const itemIdentity=useMemo(()=>items.map(item=>item.id).join('\u0000'),[items]);
 useEffect(()=>{setSearch('');},[open,sessionKey,itemIdentity]);
 const itemIds=new Set(items.map(item=>item.id));
 const selectionIds=selectedIds.filter(id=>itemIds.has(id));
 const selected=new Set(selectionIds);
 const visible=useMemo(()=>items.filter(item=>item.title.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())),[items,search]);
 const visibleIds=new Set(visible.map(item=>item.id));
 const hiddenSelectedCount=selectionIds.filter(id=>!visibleIds.has(id)).length;
 return <WorkspaceDialog open={open} title={title} onClose={onClose} pending={pending} returnFocusRef={returnFocusRef}
  description={`共 ${items.length} 个视频，选择要导入的内容。`}
  className="workspace-import-selection flex max-w-2xl max-h-[calc(100dvh-2rem)] flex-col overflow-hidden p-0"
  backdropClassName="workspace-import-selection-backdrop"
  headerClassName="workspace-import-selection-header shrink-0 border-b border-line px-6 py-5 pr-14"
  bodyClassName="workspace-import-selection-body mt-0 min-h-0 flex flex-1 flex-col overflow-hidden"
  footerClassName="workspace-import-selection-footer mt-0 shrink-0 border-t border-line"
  footer={<><p className="workspace-import-selection-count" aria-live="polite">已选 <strong>{selectionIds.length}</strong> / {items.length} 个视频</p><div className="workspace-import-selection-actions"><button type="button" disabled={pending} onClick={onClose}>取消</button><button type="button" disabled={pending||selectionIds.length===0} onClick={()=>onConfirm(selectionIds)} className="workspace-import-selection-confirm">{pending?'正在准备…':confirmLabel}</button></div></>}>
  <div className="workspace-import-selection-toolbar">
   <label className="workspace-import-selection-search workspace-input-surface">
    <Search size={15} className="shrink-0 text-faint" aria-hidden="true"/>
    <input aria-label="搜索待导入视频" value={search} disabled={pending} onChange={event=>setSearch(event.target.value)} placeholder="搜索视频" className="min-w-0 flex-1 bg-transparent text-sm text-body outline-none placeholder:text-ghost disabled:opacity-50"/>
    {search&&<button type="button" disabled={pending} onClick={()=>setSearch('')} aria-label="清空搜索" className="workspace-search-clear"><X size={14}/></button>}
   </label>
   <div className="workspace-import-selection-bulk" role="group" aria-label="批量选择待导入视频">
    <p>作用于全部视频</p><div><button type="button" disabled={pending} onClick={()=>onChange(items.map(item=>item.id))}>全选</button><button type="button" disabled={pending||selectionIds.length===0} onClick={()=>onChange([])}>全不选</button></div>
   </div>
   {search.trim()&&<p role="status" aria-live="polite" className="workspace-import-selection-search-note">找到 {visible.length} 个视频。{hiddenSelectedCount>0&&<> {hiddenSelectedCount} 个已选视频不在当前搜索结果中，确认后也会导入。</>}</p>}
  </div>
  <div data-workspace-import-selection-list role="region" aria-label="待导入视频" className="workspace-import-selection-list">{visible.map(item=>{
   const isSelected=selected.has(item.id);
   return <button key={item.id} type="button" role="checkbox" aria-checked={isSelected} disabled={pending}
    onClick={()=>onChange(isSelected?selectionIds.filter(id=>id!==item.id):[...selectionIds,item.id])}
    className="workspace-import-selection-item">
    <span aria-hidden="true" className="workspace-import-selection-check"><Check size={13} strokeWidth={3}/></span>
    <span className="workspace-import-selection-item-content"><strong className="block whitespace-normal text-sm font-medium leading-relaxed text-strong [overflow-wrap:anywhere]">{item.title}</strong>{Number.isFinite(item.duration_seconds)&&item.duration_seconds>=0&&<span className="workspace-import-selection-duration">{formatDuration(item.duration_seconds)}</span>}</span>
   </button>;})}{visible.length===0&&<p className="py-10 text-center text-sm text-faint">没有匹配的视频</p>}</div>
 </WorkspaceDialog>;
}
