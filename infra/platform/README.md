# infra/platform/ — クラスタ共有の基盤（d-party 専用ではない）

ここにあるのは、k3s クラスタそのものを立ち上げる手順です。d-party 固有ではなく、**同じ k3s クラスタに
同居する他サービスにも共通**のものです。

> 🚀 **クラスタをゼロから立ち上げる手順**（ノード OS 準備 → k3s 導入 → ツール →（任意で）共有 PriorityClass）は
> [`CLUSTER-BOOTSTRAP.md`](CLUSTER-BOOTSTRAP.md) を参照。初期 2 台 → 後から増強する前提でまとめています。

| ファイル | 中身 |
|---|---|
| `CLUSTER-BOOTSTRAP.md` | ノード OS の準備 · k3s の導入 · kubectl / helm · 共有 PriorityClass（任意） |

## 廃止したもの: クラスタ内ローカルレジストリ

以前はここに、クラスタ内のローカルレジストリ（`registry.yaml`。`registry:2` · `registry` Namespace ·
NodePort `30500`）と、各ノードの containerd のミラー設定（`k3s-registries.yaml`）を置いていました。
`../build/` の BuildKit の Job がクラスタ内でイメージをビルドして、ここへ push する経路です。2026-12 に、
リポジトリからも本番のクラスタからも取り除きました。

- 本番はこの経路を使っていませんでした。d-party のイメージは GHCR（`ghcr.io/d-party/{backend,frontend}`。
  `Release` ワークフローが版のタグで push する）から取っています（[`../README.md` §3.2](../README.md)）。
- レジストリは認証が無く、削除もでき、NodePort が全ノードの LAN 側に開いていました。LAN の機器から誰でも
  イメージを上書き · 削除でき、push でノードのディスクを埋められました（セキュリティスキャン F1 / F2）。

戻すときは、少なくとも次を先に用意してください。

- registry の認証（htpasswd など）と TLS。BuildKit の Job と各ノードの `registries.yaml` に認証情報を渡す
- ノードのファイアウォールで、30500 を LAN から閉じる（Kubernetes では 1 つの NodePort だけを loopback に
  限れない。`hostIP: 127.0.0.1` の hostPort で出す方法もある）
- registry の namespace に、push する Job だけを通す NetworkPolicy
- `REGISTRY_STORAGE_DELETE_ENABLED` は無効にする
- `latest` + `pullPolicy: Always` で配らない（変わらないタグか digest で配る）

### 既存のクラスタでの片付け（本番は 2026-12-14 に実施済み）

```bash
# registry を使っている workload が無いことを確かめる（何も出なければよい）
kubectl get pods,jobs,cronjobs,deploy,sts,ds -A -o jsonpath='{range .items[*]}{.metadata.namespace}/{.metadata.name}: {..image}{"\n"}{end}' \
  | grep -E 'registry\.registry|:30500'

kubectl delete namespace registry
# local-path の PV は Retain のことがある。残っていれば PV と、ノード上のデータを消す
kubectl get pv | grep registry/registry-data
kubectl delete pv <PV の名前>
sudo rm -rf /var/lib/rancher/k3s/storage/<PV の名前>_registry_registry-data   # PV が載っていたノードで
```

各ノードの `/etc/rancher/k3s/registries.yaml` に残るミラー設定は、使われないだけで害はありません。消すなら
ファイルを消して `k3s`（server）· `k3s-agent`（agent）を再起動します。
