import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, BackHandler, Linking, StatusBar, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import type { Conversation } from '../../web/shared/chat-core';
import { listConversations, loadCachedAccount, restoreSession, setRealtimeActive, type RestoreStatus } from './lib/core';
import type { Destination } from '../../web/shared/forward-core';
import { clearShared, getPendingShare, type PendingShare } from './lib/share';
import { isStandby, loadStandby } from './lib/standby';
import { flushOutbox } from './lib/outbox';
import { stopRadar } from './lib/radar';
import { syncStrangers } from './lib/strangers';
import { loadNotifySetting, startNotifications, stopNotifications, updateNotificationPresence } from './lib/notify';
import { AuthScreen } from './screens/AuthScreen';
import { ChatListScreen } from './screens/ChatListScreen';
import { ChatScreen } from './screens/ChatScreen';
import { GroupScreen } from './screens/GroupScreen';
import { NewGroupScreen } from './screens/NewGroupScreen';
import { ShareScreen } from './screens/ShareScreen';
import { NearbyChatScreen } from './screens/NearbyChatScreen';
import { NearbyScreen } from './screens/NearbyScreen';
import { DevicesScreen } from './screens/DevicesScreen';
import { colors, isDarkMode, loadTheme, onThemeChange, themeVersion, ui } from './theme';

// boot = membaca profil tersimpan (sekejap, layar kosong); loading = belum pernah masuk di perangkat ini
type Screen = { name: 'boot' } | { name: 'loading' } | { name: 'auth' } | { name: 'list' } | { name: 'chat'; conversation: Conversation; share?: PendingShare } | { name: 'nearby' } | { name: 'devices' } | { name: 'nearbyChat'; userId: string } | { name: 'newGroup'; invite?: string } | { name: 'group'; groupId: string; share?: PendingShare } | { name: 'share'; share: PendingShare };

const RETRY_MS = 15_000;

// Hanya link undangan grup yang dikenali (deep link dari intent filter AndroidManifest); URL lain diabaikan.
const isInviteLink = (url: string | null | undefined): url is string => Boolean(url && /^https:\/\/[^/]+\/grup\/gabung#.+/.test(url));

const App = () => {
  const [screen, setScreen] = useState<Screen>({ name: 'boot' });
  const activeConversation = useRef<string | null>(null);
  const [themeTick, setThemeTick] = useState(0);
  const signedInRef = useRef(false);
  const openPendingInvite = () => {
    const invite = pendingInvite.current;
    pendingInvite.current = null;
    if (invite) setScreen({ name: 'newGroup', invite });
  };
  const signedIn =
    screen.name === 'list' || screen.name === 'chat' || screen.name === 'nearby' || screen.name === 'nearbyChat' || screen.name === 'newGroup' || screen.name === 'group' || screen.name === 'share';

  // Deep link undangan: bila belum masuk, disimpan dan dibuka setelah masuk.
  const pendingInvite = useRef<string | null>(null);
  useEffect(() => {
    const open = (url: string | null | undefined) => {
      if (!isInviteLink(url)) return;
      pendingInvite.current = url;
    };
    void Linking.getInitialURL().then(open).catch(() => undefined);
    const sub = Linking.addEventListener('url', ({ url }) => {
      open(url);
      if (signedInRef.current) openPendingInvite();
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // keluar dari akun: siaran dekat ikut berhenti
  useEffect(() => {
    signedInRef.current = signedIn;
    if (!signedIn) void stopRadar();
    else openPendingInvite();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signedIn]);

  // Daftar chat dari cache lokal tampil seketika; sesi dan kunci dipulihkan di belakang.
  // 'offline' = sinyal belum ada: tetap di daftar (cache), dicoba lagi berkala dan saat app dibuka kembali.
  useEffect(() => {
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;

    const settle = (status: RestoreStatus) => {
      if (cancelled) return;
      if (status === 'offline') {
        setScreen(current => (current.name === 'loading' || current.name === 'boot' ? { name: 'auth' } : current));
        retry = setTimeout(() => restoreSession().then(settle).catch(() => undefined), RETRY_MS);
        return;
      }
      setScreen(current => {
        if (status !== 'ready') return { name: 'auth' };
        return current.name === 'loading' || current.name === 'boot' ? { name: 'list' } : current;
      });
      if (status === 'ready') {
        flushOutbox().catch(() => undefined);
        syncStrangers().catch(() => undefined);
      }
    };

    loadTheme()
      .catch(() => undefined)
      .then(() => loadCachedAccount())
      .then(cached => {
        setScreen(cached ? { name: 'list' } : { name: 'loading' });
        return restoreSession();
      })
      .then(settle)
      .catch(() => setScreen({ name: 'auth' }));

    loadStandby().catch(() => undefined);
    const sub = AppState.addEventListener('change', state => {
      // mode standby: koneksi realtime tidak diputus di latar belakang
      setRealtimeActive(state === 'active' || isStandby());
      if (state === 'active') {
        flushOutbox().catch(() => undefined);
        syncStrangers().catch(() => undefined);
      }
    });
    return () => {
      cancelled = true;
      clearTimeout(retry);
      sub.remove();
    };
  }, []);

  useEffect(() => onThemeChange(() => setThemeTick(themeVersion())), []);

  // "Bagikan ke seru24" dari aplikasi lain: isi yang menunggu dibaca saat sudah masuk dan setiap app dibuka kembali.
  useEffect(() => {
    if (!signedIn) return undefined;
    const check = () => void getPendingShare().then(share => (share ? setScreen({ name: 'share', share }) : undefined));
    check();
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') check();
    });
    return () => sub.remove();
  }, [signedIn]);

  const cancelShare = () => {
    void clearShared();
    setScreen({ name: 'list' });
  };

  /** Buka tujuan yang dipilih; isinya dikirim dari layar itu (teks jadi draf, file langsung diunggah). */
  const openShared = async (destination: Destination, share: PendingShare) => {
    if (destination.kind === 'group') {
      setScreen({ name: 'group', groupId: destination.conversationId, share });
      return;
    }
    const [conversation] = await listConversations({ id: destination.conversationId }).catch(() => []);
    if (conversation) setScreen({ name: 'chat', conversation, share });
    else cancelShare();
  };

  // Tombol back: kembali satu layar, bukan keluar app. Dari daftar chat dibiarkan keluar (return false).
  // chat dan group menangani back sendiri (menutup panel dulu).
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (screen.name === 'share') cancelShare();
      else if (screen.name === 'nearbyChat') setScreen({ name: 'nearby' });
      else if (screen.name === 'nearby' || screen.name === 'newGroup' || screen.name === 'devices') setScreen({ name: 'list' });
      else return false;
      return true;
    });
    return () => sub.remove();
  }, [screen]);

  useEffect(() => {
    activeConversation.current = screen.name === 'chat' ? screen.conversation.id : screen.name === 'group' ? screen.groupId : null;
    if (signedIn) updateNotificationPresence(activeConversation.current);
  }, [screen, signedIn]);

  // notifikasi pesan baru selama sudah masuk; berhenti saat keluar
  useEffect(() => {
    if (!signedIn) return;
    let cancelled = false;
    void loadNotifySetting().then(() => {
      if (!cancelled) startNotifications(() => activeConversation.current);
    }).catch(() => {});
    return () => {
      cancelled = true;
      stopNotifications();
    };
  }, [signedIn]);

  const content = () => {
    switch (screen.name) {
      case 'boot':
        return <View style={ui.screen} />;
      case 'loading':
        return (
          <View style={[ui.screen, { alignItems: 'center', justifyContent: 'center' }]}>
            <ActivityIndicator color={colors.accent} />
          </View>
        );
      case 'auth':
        return <AuthScreen onSignedIn={() => setScreen({ name: 'list' })} />;
      case 'list':
        return (
          <ChatListScreen
            onOpen={conversation => setScreen({ name: 'chat', conversation })}
            onOpenNearby={() => setScreen({ name: 'nearby' })}
            onOpenGroup={groupId => setScreen({ name: 'group', groupId })}
            onNewGroup={() => setScreen({ name: 'newGroup' })}
            onSignedOut={() => setScreen({ name: 'auth' })}
            onOpenDevices={() => setScreen({ name: 'devices' })}
          />
        );
      case 'nearby':
        return (
          <NearbyScreen
            onBack={() => setScreen({ name: 'list' })}
            onOpenStranger={userId => setScreen({ name: 'nearbyChat', userId })}
            onOpenContact={conversation => setScreen({ name: 'chat', conversation })}
          />
        );
      case 'devices':
        return <DevicesScreen onBack={() => setScreen({ name: 'list' })} />;
      case 'nearbyChat':
        return <NearbyChatScreen userId={screen.userId} onBack={() => setScreen({ name: 'nearby' })} />;
      case 'chat':
        return <ChatScreen conversation={screen.conversation} share={screen.share} onBack={() => setScreen({ name: 'list' })} />;
      case 'newGroup':
        return <NewGroupScreen key={screen.invite ?? "new"} initialInvite={screen.invite} onBack={() => setScreen({ name: 'list' })} onOpenGroup={groupId => setScreen({ name: 'group', groupId })} />;
      case 'share':
        return <ShareScreen share={screen.share} onCancel={cancelShare} onChoose={destination => void openShared(destination, screen.share)} />;
      case 'group':
        return <GroupScreen groupId={screen.groupId} share={screen.share} onBack={() => setScreen({ name: 'list' })} />;
    }
  };

  return (
    <SafeAreaProvider>
      <StatusBar barStyle={isDarkMode() ? 'light-content' : 'dark-content'} {...{ backgroundColor: colors.bg }} />
      {/* key: layar dipasang ulang saat tema berganti agar gaya memakai warna baru */}
      <SafeAreaView key={themeTick} style={ui.screen}>{content()}</SafeAreaView>
    </SafeAreaProvider>
  );
};

export default App;
