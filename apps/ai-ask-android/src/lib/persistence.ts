import type { DeviceLibrary } from './library'
import { MOBILE } from './constants'

type StoredDevice = Omit<DeviceLibrary, 'provider' | 'publicKey'> & Partial<Pick<DeviceLibrary, 'provider' | 'publicKey'>>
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

/** 便签与归属保存在应用沙盒，读取失败时保留既有记录供重试。 */
export async function readDevice(): Promise<StoredDevice | undefined> {
  const db = await database()
  return new Promise((resolve, reject) => {
    const request = db.transaction(MOBILE.store).objectStore(MOBILE.store).get('device')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

/** 等待原子事务提交，页面随后才确认保存成功。 */
export async function writeDevice(device: DeviceLibrary): Promise<void> {
  const db = await database()
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(MOBILE.store, 'readwrite', { durability: 'strict' })
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error)
    transaction.objectStore(MOBILE.store).put(device, 'device')
  })
}
