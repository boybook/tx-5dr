// Development-only page (not a build input): HeroUI v2 and v3 side by side on
// the shared tokens, for checking style isolation and tuning tokens during the
// v3 migration. Open /dev/heroui-coexistence.html on the Vite dev server;
// ?theme=dark selects the dark theme.
import React, { useState } from 'react';
import ReactDOM from 'react-dom/client';
import * as V2 from '@heroui/react';
import * as V3 from '@heroui-v3/react';
import '../styles/global';

const theme = new URLSearchParams(window.location.search).get('theme') === 'dark' ? 'dark' : 'light';
for (const element of [document.documentElement, document.body]) {
  element.classList.remove('light', 'dark');
  element.classList.add(theme);
}

function Row({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-default-500">{title}</h2>
      <div className="flex flex-wrap items-center gap-3">{children}</div>
    </section>
  );
}

function V2Column() {
  const [modalOpen, setModalOpen] = useState(false);
  return (
    <div className="flex flex-col gap-5" data-testid="v2">
      <Row title="Button">
        <V2.Button color="primary">Primary</V2.Button>
        <V2.Button variant="flat">Flat</V2.Button>
        <V2.Button color="danger" variant="flat">Danger</V2.Button>
        <V2.Button onPress={() => setModalOpen(true)}>Modal</V2.Button>
      </Row>
      <Row title="Chip">
        <V2.Chip color="primary" variant="flat">Accent</V2.Chip>
        <V2.Chip color="success" variant="flat">Success</V2.Chip>
        <V2.Chip color="warning" variant="flat">Warning</V2.Chip>
        <V2.Chip color="danger" variant="flat">Danger</V2.Chip>
      </Row>
      <Row title="Form">
        <V2.Input label="Callsign" placeholder="BG5DRB" className="max-w-56" />
        <V2.Switch defaultSelected>Auto</V2.Switch>
      </Row>
      <Row title="Overlay">
        <V2.Tooltip content="v2 tooltip" isOpen placement="bottom">
          <V2.Button variant="bordered">Tooltip</V2.Button>
        </V2.Tooltip>
      </Row>
      <V2.Card className="mt-6 max-w-sm">
        <V2.CardHeader className="font-semibold">Card</V2.CardHeader>
        <V2.CardBody className="text-sm text-default-500">content1 surface</V2.CardBody>
      </V2.Card>
      <V2.Alert color="warning" title="Alert" description="Warning status" />
      <V2.Modal isOpen={modalOpen} onOpenChange={setModalOpen}>
        <V2.ModalContent>
          <V2.ModalHeader>v2 modal</V2.ModalHeader>
          <V2.ModalBody>Backdrop is the v2 overlay color.</V2.ModalBody>
        </V2.ModalContent>
      </V2.Modal>
    </div>
  );
}

function V3Column() {
  return (
    <div className="flex flex-col gap-5" data-testid="v3">
      <Row title="Button">
        <V3.Button variant="primary">Primary</V3.Button>
        <V3.Button variant="tertiary">Tertiary</V3.Button>
        <V3.Button variant="danger-soft">Danger</V3.Button>
        <V3.Modal>
          <V3.Button variant="secondary">Modal</V3.Button>
          <V3.Modal.Backdrop>
            <V3.Modal.Container>
              <V3.Modal.Dialog>
                <V3.Modal.Header>
                  <V3.Modal.Heading>v3 modal</V3.Modal.Heading>
                </V3.Modal.Header>
                <V3.Modal.Body>Backdrop is the v3 backdrop color.</V3.Modal.Body>
              </V3.Modal.Dialog>
            </V3.Modal.Container>
          </V3.Modal.Backdrop>
        </V3.Modal>
      </Row>
      <Row title="Chip">
        <V3.Chip color="accent" variant="soft">Accent</V3.Chip>
        <V3.Chip color="success" variant="soft">Success</V3.Chip>
        <V3.Chip color="warning" variant="soft">Warning</V3.Chip>
        <V3.Chip color="danger" variant="soft">Danger</V3.Chip>
      </Row>
      <Row title="Form">
        <V3.TextField className="max-w-56">
          <V3.Label>Callsign</V3.Label>
          <V3.Input placeholder="BG5DRB" />
        </V3.TextField>
        <V3.Switch defaultSelected>
          <V3.Switch.Control>
            <V3.Switch.Thumb />
          </V3.Switch.Control>
          <V3.Switch.Content>Auto</V3.Switch.Content>
        </V3.Switch>
      </Row>
      <Row title="Overlay">
        <V3.Tooltip isOpen delay={0}>
          <V3.Tooltip.Trigger>
            <V3.Button variant="outline">Tooltip</V3.Button>
          </V3.Tooltip.Trigger>
          <V3.Tooltip.Content placement="bottom">v3 tooltip</V3.Tooltip.Content>
        </V3.Tooltip>
      </Row>
      <V3.Card className="mt-6 max-w-sm">
        <V3.Card.Header>
          <V3.Card.Title>Card</V3.Card.Title>
          <V3.Card.Description>surface</V3.Card.Description>
        </V3.Card.Header>
      </V3.Card>
      <V3.Alert status="warning">
        <V3.Alert.Indicator />
        <V3.Alert.Content>
          <V3.Alert.Title>Alert</V3.Alert.Title>
          <V3.Alert.Description>Warning status</V3.Alert.Description>
        </V3.Alert.Content>
      </V3.Alert>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <V2.HeroUIProvider>
      <main className="grid min-h-screen grid-cols-2 gap-10 p-8">
        <div>
          <h1 className="mb-4 text-lg font-semibold">HeroUI v2</h1>
          <V2Column />
        </div>
        <div>
          <h1 className="mb-4 text-lg font-semibold">HeroUI v3</h1>
          <V3Column />
        </div>
      </main>
    </V2.HeroUIProvider>
  </React.StrictMode>,
);
