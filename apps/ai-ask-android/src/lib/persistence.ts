import type { DeviceLibrary, Library } from './library'
import { capacitor } from '@h-ai/capacitor'
import { MOBILE } from './constants'
import { WorkspaceStorage } from './native'

let opened: Promise<IDBDatabase> | undefined

function database(): Promise<IDBDatabase> {
  opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(MOBILE.database, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(MOBILE.store)
    request.onsuccess = () => {
      request.result.onversionchange = () => {
        request.result.close()
        opened = undefined
      }
      resolve(request.result)
    }
    request.onerror = () => reject(request.error)
  }).catch((error: unknown) => {
    opened = undefined
    throw error
  })
  return opened
}

async function readBrowserDevice(): Promise<DeviceLibrary | undefined> {
  const db = await database()
  return new Promise((resolve, reject) => {
    const request = db.transaction(MOBILE.store).objectStore(MOBILE.store).get('device')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function validate(device: DeviceLibrary): DeviceLibrary {
  const validLibrary = (library: Library) => Array.isArray(library?.notes) && Array.isArray(library.platformConfig?.platforms)
  if (!validLibrary(device?.local) || !device.accounts || typeof device.accounts !== 'object'
    || Array.isArray(device.accounts) || !Object.values(device.accounts).every(validLibrary)
    || (device.account !== null && !device.account?.userId)) {
    throw new Error('Invalid workspace')
  }
  return device
}

/** Android 只使用原生存储，浏览器预览独立使用 IndexedDB。 */
export async function readDevice(): Promise<DeviceLibrary | undefined> {
  if (!capacitor.isNative())
    return readBrowserDevice()

  const { data } = await WorkspaceStorage.read()
  return data === undefined ? undefined : validate(JSON.parse(data))
}

/** 等待原子事务提交，页面随后才确认保存成功。 */
export async function writeDevice(device: DeviceLibrary): Promise<void> {
  if (capacitor.isNative())
    return WorkspaceStorage.save({ data: JSON.stringify(validate(device)) })

  const db = await database()
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(MOBILE.store, 'readwrite', { durability: 'strict' })
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error)
    transaction.objectStore(MOBILE.store).put(device, 'device')
  })
}
