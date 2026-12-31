// Grafana (REQ-0050): its own server from docker-compose, shown as it is. A separate origin on purpose:
// Grafana's scripts must not be able to call CT's APIs.
// shortcut: assumes the browser runs on the Docker host; a remote (EC2) setup needs a configurable address.
export default function GrafanaPage() {
  return <section className="overview-page grafana-page" aria-label="Grafana">
    <iframe title="Grafana" src={`http://${location.hostname}:54330/`} data-ui-id="page.overview.grafana" data-ui-info="Grafana 화면(docker-compose, 127.0.0.1:54330). CT 버튼으로 홈 그림에 돌아간다"/>
  </section>;
}
