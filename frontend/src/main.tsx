import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { Controller, themeOptions } from './controller.js';
import { Screen, Nav } from './ui/screens.js';
import { bindMoneyFields } from './ui/money-input.js';
import './ui/style.css';

const model = new Controller();

function Editor({ controller }: {controller: Controller}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const fields = useRef<HTMLDivElement>(null);
  const modal = controller.modalState;
  useLayoutEffect(() => {
    if (!modal || !dialog.current || !fields.current) return;
    controller.modalShown(dialog.current);
    bindMoneyFields(fields.current);
  }, [controller, modal?.id]);
  return <dialog id="editor" ref={dialog} aria-labelledby="form-title"
    onCancel={event => {event.preventDefault(); void controller.closeEditor();}}>
    <form id="form" onSubmit={event => {
      event.preventDefault();
      void controller.submit(new FormData(event.currentTarget));
    }}>
      <h2 id="form-title">{modal?.title}</h2>
      <div ref={fields} key={modal?.id} id="fields">{modal?.fields}</div>
      <p id="error" role="alert">{controller.modalError}</p>
      <div className="actions">
        <button id="cancel" type="button" disabled={controller.submittingAccount} onClick={() => void controller.closeEditor()}>
          {modal?.cancelLabel ?? 'Cancelar'}
        </button>
        <button className="primary" type="submit" hidden={modal?.hideSubmit} disabled={controller.submitting || controller.submittingAccount}>
          {modal?.submitLabel ?? 'Salvar'}
        </button>
      </div>
    </form>
  </dialog>;
}

function App() {
  useSyncExternalStore(model.subscribe, model.getSnapshot);
  useEffect(() => model.start(), []);
  return <>
    <div id="page-content">
      <header>
        <span className="brand-mark" aria-hidden="true">
          <img src={import.meta.env.BASE_URL + 'assets/JPCoin.png?v=jp-squirrel-white-1'} alt=""/>
        </span>
        <div><strong>Jphinance</strong><small id="status">{model.statusText}</small></div>
      </header>
      <main id="screen">
        <Screen active={model.active} rows={model.rows} selected={model.selected}
          day={model.day} theme={model.theme} themeOptions={themeOptions}
          pair={model.pair} cloudEnabled={Boolean(model.cloudAPI)} cloudLoading={model.cloudLoading}
          cloudStoreReady={Boolean(model.cloudStore)} cloud={model.cloud}
          cloudMessage={model.cloudMessage} backupMessage={model.backupMessage} onAction={model.act}/>
      </main>
    </div>
    <Nav active={model.active} onAction={model.act}/>
    <Editor controller={model}/>
  </>;
}

const target = document.getElementById('root');
if (!target) throw Error('Não foi possível iniciar o Jphinance.');
createRoot(target).render(<App/>);

if (import.meta.env.PROD && 'serviceWorker' in navigator)
  navigator.serviceWorker.register(import.meta.env.BASE_URL + 'sw.js').catch(() => {});
