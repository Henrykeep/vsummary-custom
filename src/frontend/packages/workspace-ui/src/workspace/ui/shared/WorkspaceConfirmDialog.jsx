import {AlertTriangle} from 'lucide-react';
import {WorkspaceDialog} from './WorkspaceDialog';
export function WorkspaceConfirmDialog({open,title,description,confirmLabel='确认',cancelLabel='取消',destructive=false,pending=false,onConfirm,onCancel}) {
 return <WorkspaceDialog open={open} title={title} description={description} icon={<AlertTriangle size={18}/>} pending={pending} onClose={onCancel} footer={<>
  <button type="button" onClick={onCancel} disabled={pending} className="rounded-lg border border-line bg-surface px-4 py-2 text-sm font-medium text-subtle transition-colors hover:bg-soft hover:text-strong disabled:opacity-50">{cancelLabel}</button>
  <button type="button" onClick={onConfirm} disabled={pending} className={`rounded-lg px-4 py-2 text-sm font-semibold disabled:opacity-50 ${destructive?'btn-danger':'bg-inverse text-on-inverse hover:opacity-90'}`}>{pending?'处理中...':confirmLabel}</button>
 </>}/>;
}
