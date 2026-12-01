import {useId,useRef} from 'react';
import {createPortal} from 'react-dom';
import {AnimatePresence,motion} from 'framer-motion';
import {X} from 'lucide-react';
import {twMerge} from 'tailwind-merge';
import {FocusTrapScope,useFocusTrap} from '../../../shared/lib/useFocusTrap';

/** Dialog surface shared by confirmation, rename and host account forms. */
export function WorkspaceDialog({
  open,title,description,icon,eyebrow,header,align='start',
  className,headerClassName,bodyClassName,footerClassName,iconClassName,backdropClassName,
  pending=false,onClose,onSubmit,showClose=Boolean(onClose),closeLabel='关闭',returnFocusRef,focusFirstField=true,children,footer,
}) {
  const id=useId(),ref=useRef(null),backdrop=useRef(false);
  const {isTopmost,layer,scopeRef}=useFocusTrap(ref,open,{returnFocusRef,focusFirstField});
  const descriptionId=description?`${id}-description`:undefined;
  const Panel=onSubmit?motion.form:motion.div;
  return createPortal(<FocusTrapScope trapRef={scopeRef}><AnimatePresence>{open&&<motion.div initial={{opacity:0}} animate={{opacity:1}} exit={{opacity:0}}
    className={twMerge('fixed inset-0 z-[80] flex items-center justify-center bg-black/45 p-4 backdrop-blur-sm',backdropClassName)} style={{zIndex:layer}}
    onPointerDown={event=>{backdrop.current=event.button===0&&event.target===event.currentTarget;}}
    onPointerUp={event=>{if(backdrop.current&&event.target===event.currentTarget&&!pending&&isTopmost())onClose?.();backdrop.current=false;}}>
    <Panel ref={ref} role="dialog" aria-modal="true" aria-labelledby={id} aria-describedby={descriptionId} initial={{opacity:0,scale:0.96,y:12}} animate={{opacity:1,scale:1,y:0}} exit={{opacity:0,scale:0.96,y:12}}
      transition={{type:'spring',stiffness:360,damping:28}} className={twMerge('workspace-elevated-panel relative flex max-h-[calc(100dvh-2rem)] w-full max-w-md flex-col overflow-y-auto rounded-2xl border p-6',className)}
      onKeyDown={event=>{if(event.key==='Escape'&&!event.defaultPrevented){event.preventDefault();event.stopPropagation();if(!pending&&isTopmost())onClose?.();}}}
      onSubmit={onSubmit?event=>{event.preventDefault();if(!pending)onSubmit(event);}:undefined}>
      {showClose&&onClose&&<button type="button" onClick={()=>{if(!pending&&isTopmost())onClose();}} disabled={pending} aria-label={closeLabel} className="absolute right-4 top-4 rounded-xl p-2 text-faint transition-colors hover:bg-soft hover:text-strong disabled:opacity-50"><X size={17}/></button>}
      {header!==undefined?<div className={twMerge('shrink-0',headerClassName)}><h3 id={id} className="sr-only">{title}</h3>{description&&<p id={descriptionId} className="sr-only">{description}</p>}{header}</div>:<div className={twMerge('flex shrink-0 items-start gap-4',showClose&&onClose&&align!=='center'&&'pr-8',align==='center'&&'flex-col items-center text-center',headerClassName)}>{icon&&<div className={twMerge('flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-accent/20 bg-accent/10 text-accent',iconClassName)}>{icon}</div>}
        <div className="min-w-0 flex-1">{eyebrow&&<p className="font-mono text-[10.5px] font-medium uppercase tracking-[0.08em] text-faint">{eyebrow}</p>}<h3 id={id} style={{fontFamily:'var(--font-editorial)'}} className="text-[19px] font-semibold tracking-[-0.015em] text-strong">{title}</h3>{description&&<p id={descriptionId} className="mt-2 text-sm leading-relaxed text-subtle">{description}</p>}</div></div>}
      {children&&<div className={twMerge('mt-5 min-h-0 overflow-y-auto',bodyClassName)}>{children}</div>}{footer&&<div className={twMerge('mt-6 flex shrink-0 justify-end gap-3',footerClassName)}>{footer}</div>}
    </Panel>
  </motion.div>}</AnimatePresence></FocusTrapScope>,document.body);
}
