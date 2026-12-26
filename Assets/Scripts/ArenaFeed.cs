using System;
using System.IO;
using System.Net.WebSockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace Hyunja
{
    // Unity consumes the latest complete snapshot. Intermediate frames never queue up.
    internal sealed class ArenaFeed : IDisposable
    {
        readonly CancellationTokenSource stop = new CancellationTokenSource();
        readonly object gate = new object();
        string welcome;
        string snapshot;
        bool online;
        readonly Task loop;

        public ArenaFeed(Uri endpoint)
        {
            loop = Task.Run(() => Listen(endpoint, stop.Token));
        }

        public bool Read(out string greeting, out string state)
        {
            lock (gate)
            {
                greeting = welcome;
                state = snapshot;
                welcome = snapshot = null;
                return online;
            }
        }

        async Task Listen(Uri endpoint, CancellationToken cancellation)
        {
            var buffer = new byte[16384];
            while (!cancellation.IsCancellationRequested)
            {
                try
                {
                    using var socket = new ClientWebSocket();
                    using var cancel = cancellation.Register(socket.Abort);
                    await socket.ConnectAsync(endpoint, cancellation);
                    using var bytes = new MemoryStream(buffer.Length);
                    bool first = true;
                    while (socket.State == WebSocketState.Open && !cancellation.IsCancellationRequested)
                    {
                        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
                        deadline.CancelAfter(TimeSpan.FromSeconds(6));
                        var part = await socket.ReceiveAsync(new ArraySegment<byte>(buffer), deadline.Token);
                        if (part.MessageType != WebSocketMessageType.Text || bytes.Length + part.Count > 512 * 1024) break;
                        bytes.Write(buffer, 0, part.Count);
                        if (!part.EndOfMessage) continue;
                        var message = Encoding.UTF8.GetString(bytes.GetBuffer(), 0, (int)bytes.Length);
                        bytes.SetLength(0);
                        lock (gate)
                        {
                            if (first) welcome = message;
                            else snapshot = message;
                            first = false;
                            online = true;
                        }
                    }
                }
                catch (Exception e) when (e is WebSocketException || e is OperationCanceledException ||
                                          e is IOException || e is ObjectDisposedException ||
                                          e is System.Net.Sockets.SocketException)
                {
                    // The server may start later than the scene or be restarted between demos.
                }
                finally
                {
                    lock (gate)
                    {
                        online = false;
                        welcome = snapshot = null;
                    }
                }
                if (!cancellation.IsCancellationRequested)
                    await Task.Delay(1000, cancellation);
            }
        }

        public void Dispose()
        {
            stop.Cancel();
            loop.ContinueWith(_ => stop.Dispose(), TaskScheduler.Default);
        }
    }
}
